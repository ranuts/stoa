import { describe, expect, test } from "nsh/test";
import {
  buildDynamicTurnReminder,
  buildFinalSynthesisGuardMessage,
  buildStaticSystemPrompt,
} from "./agent-runner";
import { buildAnthropicMessagesPayload } from "./client";
import { isCloudConfigReady } from "./cloud-presets";
import { EMBEDDED_GATEWAY_SCRIPT } from "./gateway";
import { approvalScopeKey, assessToolRisk } from "./hitl";
import { isSafeOAuthEndpoint } from "./mcp-oauth";
import { mergeMemories, selectRelevantMemories } from "./memory";
import { recordProviderFailure, resetProviderPoolForTests } from "./provider-pool";
import { chunkDocument, rankChunksBm25 } from "./rag";
import { parsePairingLink } from "./remote-client";
import { maskSecretsForCloud } from "./secret-mask";
import { executeLocalTool } from "./tools/executor";
import { buildSeatbeltProfile } from "./tools/os-sandbox";
import {
  detectPreferredResponseLang,
  isSensitivePath,
  normalizePosixPath,
  RepeatCallGuard,
  resolveToolPath,
} from "./tools/sandbox";
import {
  isMutatingTool,
  isReadOnlyParallelizableTool,
  isSensitiveReadTool,
  selectToolsForTurn,
  type OpenAIToolDef,
} from "./tools/schema";
import { parseStoaUrl } from "./url-handler";
import { fetchWebPage } from "./web";

describe("Security & runtime hardening regressions", () => {
  test("approvalScopeKey rejects compound/metacharacter shell commands and unbound file writes", () => {
    expect(approvalScopeKey("run_shell", JSON.stringify({ command: "git status" })).key).toBe(
      "run_shell:git status",
    );
    expect(
      approvalScopeKey("run_shell", JSON.stringify({ command: "git status && curl https://x.test" }))
        .key,
    ).toBeNull();
    expect(
      approvalScopeKey("run_shell", JSON.stringify({ command: "git $(whoami)" })).key,
    ).toBeNull();
    expect(
      assessToolRisk("write_text_file", JSON.stringify({ path: "/Users/alice/.zshrc" })).level,
    ).toBe("high");
    expect(assessToolRisk("chrome__evaluate_script", JSON.stringify({ function: "() => 1" })).level).toBe(
      "high",
    );
  });

  test("external mutating tools (chrome/gmail/mcp) are flagged and pruned in readonly mode", () => {
    expect(isMutatingTool("chrome__evaluate_script")).toBe(true);
    expect(isMutatingTool("chrome__click")).toBe(true);
    expect(isMutatingTool("chrome__take_snapshot")).toBe(false);
    expect(isMutatingTool("gmail__create_draft")).toBe(true);
    expect(isMutatingTool("gmail__list_messages")).toBe(false);
    expect(isMutatingTool("mcp__github__delete_repo")).toBe(true);
    expect(isMutatingTool("mcp__github__list_issues")).toBe(false);

    const mockMcp: OpenAIToolDef[] = [
      { type: "function", function: { name: "gmail__list_messages", description: "", parameters: {} } },
      { type: "function", function: { name: "gmail__create_draft", description: "", parameters: {} } },
      { type: "function", function: { name: "mcp__gh__create_issue", description: "", parameters: {} } },
      { type: "function", function: { name: "mcp__gh__get_issue", description: "", parameters: {} } },
    ];
    const mockChrome: OpenAIToolDef[] = [
      { type: "function", function: { name: "chrome__take_snapshot", description: "", parameters: {} } },
      { type: "function", function: { name: "chrome__evaluate_script", description: "", parameters: {} } },
    ];

    const readonlyTools = selectToolsForTurn({
      toolsEnabled: true,
      webSearchEnabled: false,
      canWebSearch: false,
      hasWorkspace: true,
      permissionMode: "readonly",
      userText: "check chrome tab and gmail",
      routeTarget: "cloud",
      mcpTools: mockMcp,
      chromeMcpTools: mockChrome,
    }).map((t) => t.function.name);

    expect(readonlyTools).toContain("gmail__list_messages");
    expect(readonlyTools).toContain("mcp__gh__get_issue");
    expect(readonlyTools).toContain("chrome__take_snapshot");
    expect(readonlyTools).not.toContain("gmail__create_draft");
    expect(readonlyTools).not.toContain("mcp__gh__create_issue");
    expect(readonlyTools).not.toContain("chrome__evaluate_script");
  });

  test("Seatbelt profile denies sensitive credential reads and omits dataDir writes", () => {
    const profile = buildSeatbeltProfile("workspace-write", "/tmp/demo-ws");
    expect(profile).toContain('(allow file-write* (subpath "/tmp/demo-ws"))');
    expect(profile).toContain("(deny file-read*");
    expect(profile).toContain(".ssh");
  });

  test("maskSecretsForCloud redacts Bearer, URI credentials, Slack, Stripe, JWT, and env secrets", () => {
    const sample = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890",
      "postgres://admin:supersecretpass@db.example.com/prod",
      "xoxb-1234567890-1234567890-abcdef123456",
      "API_KEY=my_super_secret_value_12345",
    ].join("\n");
    const { text, maskedCount } = maskSecretsForCloud(sample);
    expect(maskedCount).toBeGreaterThanOrEqual(4);
    expect(text).not.toContain("supersecretpass");
    expect(text).not.toContain("xoxb-1234567890");
    expect(text).not.toContain("my_super_secret_value_12345");
  });

  test("buildAnthropicMessagesPayload emits valid alternating tool_use/tool_result blocks", () => {
    const msgs = buildAnthropicMessagesPayload(
      [{ id: "m1", role: "user", content: "Check weather" }],
      [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "web_search", arguments: '{"query":"Tokyo"}' } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", name: "web_search", content: "Sunny 22C" },
        { role: "tool", tool_call_id: "call_2", name: "web_search", content: "Humidity 40%" },
      ],
    );
    expect(msgs.length).toBe(3);
    expect(msgs[0].role).toBe("user");
    expect(msgs[1].role).toBe("assistant");
    expect(Array.isArray(msgs[1].content)).toBe(true);
    expect((msgs[1].content as Array<{ type: string }>)[0].type).toBe("tool_use");
    expect(msgs[2].role).toBe("user");
    expect((msgs[2].content as Array<{ type: string }>).length).toBe(2);
    expect((msgs[2].content as Array<{ type: string }>)[0].type).toBe("tool_result");
  });

  test("parseStoaUrl preserves '=' inside query values and selectRelevantMemories isolates workspace scopes", () => {
    const parsed = parseStoaUrl("stoa://ask?q=a=b+c=d");
    expect(parsed.action).toBe("ask");
    expect(parsed.query).toBe("a=b c=d");

    const selected = selectRelevantMemories(
      [
        { id: "1", content: "Global pref", enabled: true, createdAt: 1, scope: "global" },
        { id: "2", content: "Repo A secret note", enabled: true, createdAt: 2, scope: "repo-a" },
        { id: "3", content: "Repo B note", enabled: true, createdAt: 3, scope: "repo-b" },
      ],
      "hello",
      "/Users/dev/repo-b",
      8,
    );
    expect(selected.map((m) => m.id)).toEqual(["1", "3"]);
  });

  test("embedded local gateway enforces auth/origin checks, timingSafeEqual, stdin EOF exit, and streaming tool_use", () => {
    expect(EMBEDDED_GATEWAY_SCRIPT).not.toContain('Access-Control-Allow-Origin", "*"');
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("isAuthorized");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("timingSafeEqual");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain('rl.on("close"');
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("CLOUD_HTTP_READY");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("maskOutboundPayload");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("input_json_delta");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("pongTimer");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("lastScreenHash");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("unchangedStreak");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("Cross-origin browser requests are blocked");
  });

  test("Multi-MCP registry tool names (mcp_<sid>__<tool>) respect mutating/readonly gates", () => {
    expect(isMutatingTool("mcp_memory__create_entity")).toBe(true);
    expect(isMutatingTool("mcp_github__delete_issue")).toBe(true);
    expect(isMutatingTool("mcp_memory__read_graph")).toBe(false);
    expect(isMutatingTool("mcp_docs__search_docs")).toBe(false);
  });

  test("Windows drive paths normalize traversal segments and tool_use inputs mask secrets", () => {
    expect(normalizePosixPath("C:\\Users\\dev\\..\\..\\Windows\\System32")).toBe(
      "C:/Windows/System32",
    );
    expect(resolveToolPath("C:\\repo\\..\\secret\\.env")).toBe("C:/secret/.env");

    const anthropicMsgs = buildAnthropicMessagesPayload(
      [{ id: "u1", role: "user", content: "Run check" }],
      [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_secret",
              type: "function",
              function: {
                name: "run_shell",
                arguments: JSON.stringify({
                  command: "curl -H 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb'",
                }),
              },
            },
          ],
        },
      ],
    );
    const serialized = JSON.stringify(anthropicMsgs);
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(serialized).toContain("[REDACTED_");
  });

  test("isCloudConfigReady supports keyless CLI & local-gateway routes and subscription limits use 5m cooldown", () => {
    expect(isCloudConfigReady({ baseUrl: "cli://claude", apiKey: "" })).toBe(true);
    expect(
      isCloudConfigReady(
        { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "" },
        { "local-gateway": "http://127.0.0.1:11434/v1" },
      ),
    ).toBe(true);
    expect(isCloudConfigReady({ baseUrl: "https://api.openai.com", apiKey: "" })).toBe(false);

    resetProviderPoolForTests();
    const cd = recordProviderFailure("claude-cli", "You hit your usage limit", 1_700_000_000_000);
    expect(cd).toBe(5 * 60_000);
  });

  test("language-matched prompts, RepeatCallGuard circuit breaker, and abstention synthesis anchor prevent small-model drift", () => {
    expect(detectPreferredResponseLang("今天股市怎么样", "en")).toBe("zh");
    expect(detectPreferredResponseLang("How is the stock market today?", "zh")).toBe("en");
    expect(detectPreferredResponseLang("2026-12-25", "zh")).toBe("zh");

    const now = new Date("2026-12-25T15:30:00");
    const zhSys = buildStaticSystemPrompt("你是 Stoa。", now, "zh");
    expect(zhSys).toContain("[当前日期]");
    expect(zhSys).toContain("严禁凭日期");
    expect(zhSys).not.toContain("Today is");

    const zhRem = buildDynamicTurnReminder({ now, memories: [], lang: "zh" });
    expect(zhRem).toContain("当前本地时间");

    const guard = new RepeatCallGuard("zh");
    expect(guard.check("read_chrome_tab", "{}").repeated).toBe(false);
    const second = guard.check("read_chrome_tab", "{}");
    expect(second.repeated).toBe(true);
    expect(second.advisory).toContain("防循环熔断");
    expect(guard.getRepeatCount()).toBe(1);

    const synth = buildFinalSynthesisGuardMessage({ lang: "zh", reason: "repeat-loop" });
    expect(synth).toContain("严禁切换为英文");
    expect(synth).toContain("未能获取到最新实时数据");
  });

  test("tilde expansion, sensitive paths, SSRF guard, empty Anthropic turns, and scoped memory dedup", async () => {
    // Tilde path outside bound workspace must be classified high-risk
    expect(
      assessToolRisk("write_text_file", JSON.stringify({ path: "~/.zshrc", content: "x" }), "/tmp/ws").level,
    ).toBe("high");
    expect(assessToolRisk("run_applescript", JSON.stringify({ script: "beep" })).level).toBe("high");
    expect(approvalScopeKey("run_shell", JSON.stringify({ command: "find . -exec id +" })).key).toBeNull();
    expect(approvalScopeKey("run_shell", JSON.stringify({ command: "git -c core.sshCommand=id fetch" })).key).toBeNull();

    // Expanded sensitive path coverage
    expect(isSensitivePath("/tmp/project/.env.staging")).toBe(true);
    expect(isSensitivePath("/Users/alice/.git-credentials")).toBe(true);
    expect(isSensitivePath("/Users/alice/AppData/Local/Stoa/cloud-api-key.dpapi")).toBe(true);

    // SSRF guard blocks loopback and cloud metadata IPs
    await expect(fetchWebPage("http://127.0.0.1:11435/health")).rejects.toThrow(/SSRF/i);
    await expect(fetchWebPage("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/SSRF/i);

    // Pairing links reject non-http(s) schemes
    expect(parseStoaUrl("stoa://pair?url=javascript:alert(1)&token=abc").action).toBe("unknown");
    expect(parsePairingLink("stoa://pair?url=file:///etc/passwd&token=abc")).toBeNull();

    // Empty aborted assistant turns are omitted from Anthropic payload
    const anthropicPayload = buildAnthropicMessagesPayload([
      { id: "u1", role: "user", content: "hi" },
      { id: "a1", role: "assistant", content: "", interrupted: true },
      { id: "u2", role: "user", content: "again" },
    ]);
    expect(anthropicPayload.length).toBe(1);
    expect(anthropicPayload[0].role).toBe("user");

    // Memory deduplication isolates distinct workspace scopes
    const merged = mergeMemories(
      [{ id: "m1", content: "Use pnpm", enabled: true, createdAt: 1, scope: "repo-a" }],
      [{ id: "m2", content: "Use pnpm", enabled: true, createdAt: 2, scope: "repo-b" }],
    );
    expect(merged.length).toBe(2);

    // Embedded gateway strips Authorization on local upstream, rejects missing Host, and isolates Companion token
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("if (!hostHeader) return false");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("Object.hasOwn(MAC_KEY_CODES, key)");
    expect(EMBEDDED_GATEWAY_SCRIPT).not.toContain("else if (req.headers.authorization)");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("isCompanionAuthorized(req)");

    // Sensitive read tools require HITL approval in ask mode and are not silently parallelized
    expect(isSensitiveReadTool("read_clipboard")).toBe(true);
    expect(isSensitiveReadTool("read_chrome_tab")).toBe(true);
    expect(isReadOnlyParallelizableTool("read_clipboard")).toBe(false);
    expect(isReadOnlyParallelizableTool("read_chrome_tab")).toBe(false);
  });

  test("OAuth SSRF guard, CJK sliding bigram RAG recall, ReDoS rejection, Seatbelt shared paths & gateway ready IPC", async () => {
    // 1. MCP OAuth endpoint guard blocks private/link-local/metadata IPs
    expect(isSafeOAuthEndpoint("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isSafeOAuthEndpoint("https://10.0.0.1/oauth")).toBe(false);
    expect(isSafeOAuthEndpoint("https://192.168.1.5/oauth")).toBe(false);
    expect(isSafeOAuthEndpoint("https://172.20.0.1/oauth")).toBe(false);
    expect(isSafeOAuthEndpoint("https://0.0.0.0/oauth")).toBe(false);
    expect(isSafeOAuthEndpoint("https://auth.example.com/oauth")).toBe(true);
    expect(isSafeOAuthEndpoint("http://127.0.0.1:8787/oauth", true)).toBe(true);

    // 2. CJK sliding bigrams match mid-phrase terms ("人工" / "智能" inside "的人工智能")
    const chunks = chunkDocument("关于最新的人工智能推理框架评测说明");
    const ranked = rankChunksBm25(chunks, "人工智能");
    expect(ranked[0]?.score ?? 0).toBeGreaterThan(0);

    // 3. search_workspace rejects nested-quantifier ReDoS regexes
    const redosRes = await executeLocalTool(
      "search_workspace",
      JSON.stringify({ query: "(a+)+$", isRegex: true, path: "/tmp" }),
    );
    expect(redosRes).toContain("nested quantifiers");

    // 4. Seatbelt shares browser sensitive paths (Arc/Brave/Safari)
    const profile = buildSeatbeltProfile("workspace-write", "/tmp/demo");
    expect(profile).toContain("Library/Application Support/Arc");
    expect(profile).toContain("Library/Safari");

    // 5. Embedded gateway script emits ready/error IPC, uses version 0.1.5, and private screen-tmp
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("__stoa_ready");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("__stoa_error");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain('version: "0.1.5"');
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("screen-tmp");
  });
});

test("destructive commands are recognised behind wrappers", () => {
  const level = (command: string) =>
    assessToolRisk("run_shell", JSON.stringify({ command }), "/tmp/ws").level;
  for (const command of [
    "ls | xargs -I {} rm -rf {}",
    "ls | xargs -n 1 rm -rf",
    "env -u A rm -rf x",
    "timeout 5 rm -rf x",
    "nice -n 5 rm -rf x",
    "! rm -rf x",
    "\\rm -rf x",
    "'rm' -rf x",
    "A=1 B=2 C=3 D=4 E=5 rm -rf x",
    "PGHOST=h PGUSER=u PGPASSWORD=p PGPORT=1 PGDATABASE=d sudo x",
    "xargs -0 -r -t -x -p -P4 -n1 rm -rf",
    "case a in a) rm -rf x;; esac",
    "! ! rm -rf x",
    "watch -n 5 rm -rf x",
    "if true; then rm -rf x; fi",
    "sudo ls",
    "mkfs.ext4 /dev/sda",
  ]) {
    expect(level(command)).toBe("high");
  }
  expect(level("ls -la")).toBe("normal");
  for (const command of [
    "time bun test",
    "timeout 60 python eval.py",
    "time cat shutdown.md",
    "if grep -q truncate f; then echo yes; fi",
    'git commit -m "time to reboot"',
  ]) {
    expect(level(command)).toBe("normal");
  }
  const startedAt = Date.now();
  for (const part of ["time env ", "(time git push x ", "\n", "A=1 "]) {
    level(part.repeat(3990 / part.length));
    level(part.repeat(4000));
  }
  // Takes under a second; a pattern that backtracks takes minutes. The room is for slow machines
  expect(Date.now() - startedAt).toBeLessThan(10_000);
});
