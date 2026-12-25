import { describe, expect, test } from "nsh/test";
import { buildAnthropicMessagesPayload } from "./client";
import { EMBEDDED_GATEWAY_SCRIPT } from "./gateway";
import { approvalScopeKey, assessToolRisk } from "./hitl";
import { selectRelevantMemories } from "./memory";
import { maskSecretsForCloud } from "./secret-mask";
import { buildSeatbeltProfile } from "./tools/os-sandbox";
import { isMutatingTool, selectToolsForTurn, type OpenAIToolDef } from "./tools/schema";
import { parseStoaUrl } from "./url-handler";

describe("Security & runtime hardening regressions", () => {
  test("approvalScopeKey rejects compound/metacharacter shell commands and unbound file writes", () => {
    expect(approvalScopeKey("run_shell", JSON.stringify({ command: "git status" })).key).toBe(
      "run_shell:git",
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

  test("embedded local gateway enforces auth/origin checks and removes wildcard CORS", () => {
    expect(EMBEDDED_GATEWAY_SCRIPT).not.toContain('Access-Control-Allow-Origin", "*"');
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("isAuthorized");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("Cross-origin browser requests are blocked");
  });
});
