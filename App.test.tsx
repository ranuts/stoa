import { expect, open, test } from "nsh/test";
import { DEFAULT_CUSTOM_SKILLS, matchSlashCommands, resolveExactSlashCommand } from "./src/commands";
import { formatApprovalDetail } from "./src/harness/approvals";
import { CONNECTOR_CATALOG, filterConnectorCatalog } from "./src/connectors";
import { buildEngineArgs, buildResumableDownloadArgs, matchesModelFilename } from "./src/inference/engine";
import { buildHardwareProfile, evaluateModelFit, wiredLimitCommand } from "./src/inference/fit";
import { compactToolOutput, CURATED_TOOLS, executeLocalTool, RepeatCallGuard, safeCalculate } from "./src/harness";
import { approvalScopeKey, assessToolRisk, buildLineDiff } from "./src/harness/hitl";
import { bytesToBase64, makeDataUrl } from "./src/images";
import { stripLeakedToolCalls } from "./src/harness/agent-runner";
import { parseChromeSearchEvalOutput } from "./src/mcp-stdio";
import { beautifyLatex, parseContentBlocks } from "./src/markdown";
import { mcpToolsToOpenAI } from "./src/mcp";
import { createCustomModelSpec, MODELS } from "./src/inference/models";
import { checkReadPathSecurity, isMutatingTool, WEB_TOOLS } from "./src/harness";
import {
  createStreamPacer,
  parseStreamingBlocksCached,
  remendStreamingMarkdown,
} from "./src/stream-smooth";
import { tokenizeCode } from "./src/syntax";
import {
  applyLocalRagIfLong,
  compactConversationHistory,
  retrieveFromDocuments,
} from "./src/harness/rag";
import { recommendRoute } from "./src/inference/router";
import { isContextOverflowError, maskSecretsForCloud } from "./src/secret-mask";
import {
  exportSessionToMarkdown,
  forkSessionAtMessage,
} from "./src/session-utils";
import { isAnthropicEndpoint } from "./src/inference/client";
import en from "./locales/en.json";
import zh from "./locales/zh-CN.json";
import { SUPPORTED_LOCALES, tr } from "./src/i18n";
import { parseStoaUrl } from "./src/url-handler";
import {
  cleanReasoningText,
  extractReasoningSummary,
  formatDurationCompact,
} from "./src/components/TurnProcessView";
import { buildArtifactPreviewHtml } from "./src/components/ArtifactPreview";
import { parseWwwAuthenticateResourceMetadata } from "./src/mcp-oauth";
import { extractExplicitMemory, selectRelevantMemories } from "./src/harness/memory";
import { buildWebGroundingContext, filterRelevantResults, rewriteSearchQuery } from "./src/web";

test("auto-router selects vision, hard logic, cloud, and fast daily tiers", () => {
  expect(recommendRoute("read this screenshot", true).suggestedModelId).toBe("gemma4-e4b");
  expect(recommendRoute("fix async race condition bug", false).enableThinking).toBe(true);
  expect(recommendRoute("x".repeat(15000), false).suggestedRoute).toBe("cloud");
  expect(recommendRoute("rewrite EUR to USD", false).enableThinking).toBe(false);
});

test("local RAG compacts massive prompts, queries mounted files, and trims old turns", () => {
  const filler = "General architecture notes about frontend rendering. ".repeat(120);
  const needle = "The exact x2t-wasm bundle size is 6.6 MB after brotli compression. ";
  const bigPrompt = `${filler}\n${needle}\n${filler}\nQuestion: What is the x2t-wasm bundle size?`;

  const rag = applyLocalRagIfLong(bigPrompt, 4500);
  expect(rag.compacted).toBe(true);
  expect(rag.prompt).toContain("6.6 MB");
  expect(rag.prompt.length).toBeLessThan(bigPrompt.length);

  const fileRag = retrieveFromDocuments(
    [
      { id: "d1", name: "notes.md", text: `${filler}\n${needle}`, chars: filler.length + needle.length },
      { id: "d2", name: "other.txt", text: "Unrelated grocery list: apples, bread, milk.", chars: 44 },
    ],
    "What is the x2t-wasm bundle size?",
    2,
  );
  expect(fileRag.contextBlock).toContain("[File: notes.md");
  expect(fileRag.contextBlock).toContain("6.6 MB");

  const longHistory = Array.from({ length: 12 }, (_, i) => ({
    id: `m-${i}`,
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: `Turn ${i}: ` + "detail ".repeat(220),
  }));
  const compacted = compactConversationHistory(longHistory, 7000, 4);
  expect(compacted.length).toBe(5);
  expect(compacted[0].id).toBe("rolling-digest");
});

test("session utilities support Markdown export, and edit-and-branch", () => {
  const sessions = [
    {
      id: "s1",
      title: "Metal KV Tuning",
      messages: [
        { id: "m1", role: "user" as const, content: "Compare Q8_0 vs Q4_0 KV cache." },
        {
          id: "m2",
          role: "assistant" as const,
          content: "Q8_0/Q4_0 asymmetric KV saves ~30% memory.",
          reasoning: "Check bandwidth vs perplexity trade-off.",
        },
      ],
    },
    {
      id: "s2",
      title: "Grocery List",
      messages: [{ id: "m3", role: "user" as const, content: "Buy coffee beans." }],
    },
  ];

  const md = exportSessionToMarkdown(sessions[0]);
  expect(md).toContain("# Metal KV Tuning");
  expect(md).toContain("<summary>Thinking</summary>");
  expect(md).toContain("Q8_0/Q4_0 asymmetric KV");

  const branched = forkSessionAtMessage(sessions[0], "m1", "s1-branch");
  expect(branched?.forked.id).toBe("s1-branch");
  expect(branched?.forked.messages.length).toBe(0);
  expect(branched?.draftText).toBe("Compare Q8_0 vs Q4_0 KV cache.");
});

test("builds llama-server CLI args, resumable download args, and Anthropic detection", () => {
  const qwen9b = MODELS[0];
  const args9b = buildEngineArgs(
    {
      model: qwen9b,
      port: 8080,
      contextMode: "32k-q8q4",
      specMode: "draft",
      cpuMoeOffload: false,
      slotSavePath: "/tmp/kv-slots",
    },
    null,
  );
  expect(args9b).toContain("-ctk");
  expect(args9b).toContain("q8_0");
  expect(args9b).toContain("-ctv");
  expect(args9b).toContain("q4_0");
  expect(args9b).toContain("draft-simple,ngram-simple");
  expect(args9b).toContain("--spec-draft-hf");
  expect(args9b).toContain("--slot-save-path");

  const dl = buildResumableDownloadArgs(qwen9b, "/tmp/qwen.gguf");
  expect(dl.args).toContain("-C");
  expect(dl.args).toContain("-");
  expect(dl.url).toContain(qwen9b.hfRepo);

  expect(isAnthropicEndpoint("https://api.anthropic.com/v1")).toBe(true);
  expect(isAnthropicEndpoint("https://api.deepseek.com")).toBe(false);
  expect(isAnthropicEndpoint("https://openrouter.ai/api/v1")).toBe(false);

  expect(parseStoaUrl("stoa://ask?q=Explain%20KV%20quantization")).toEqual({
    action: "ask",
    query: "Explain KV quantization",
  });
  expect(parseStoaUrl("stoa://quick-ask")).toEqual({ action: "quick-ask", query: undefined });
  expect(parseStoaUrl("stoa://new")).toEqual({ action: "new" });

  const argsMtp = buildEngineArgs(
    {
      model: qwen9b,
      port: 8080,
      contextMode: "64k-q4",
      specMode: "mtp",
      cpuMoeOffload: false,
      ecoMode: true,
    },
    null,
  );
  expect(argsMtp).toContain("65536");
  expect(argsMtp).toContain("draft-mtp,ngram-simple");
  expect(argsMtp).toContain("-b");
  expect(argsMtp).toContain("512");

  const mcpOpenAi = mcpToolsToOpenAI([
    { name: "query_db", description: "Run read-only SQL", inputSchema: { type: "object" } },
  ]);
  expect(mcpOpenAi[0].function.name).toBe("mcp__query_db");

  const moe35b = MODELS[MODELS.length - 1];
  const argsMoe = buildEngineArgs(
    {
      model: moe35b,
      port: 8080,
      contextMode: "16k",
      specMode: "ngram",
      cpuMoeOffload: true,
    },
    null,
  );
  expect(argsMoe).toContain("--cpu-moe");
});

test("evaluates safe math, compacts long tool output, and executes curated tools", async () => {
  expect(safeCalculate("(200 * 0.75) / 6")).toBe(25);
  expect(safeCalculate("2^10 + 24")).toBe(1048);

  const big = "A".repeat(4000);
  const compacted = compactToolOutput(big, 1000);
  expect(compacted.length).toBeLessThan(1100);
  expect(compacted).toContain("compacted");

  const calcJson = await executeLocalTool("calculate", JSON.stringify({ expression: "3 * 7 + 1" }));
  expect(calcJson).toContain('"result":22');

  const sysJson = await executeLocalTool("get_system_info", "{}");
  expect(sysJson).toContain('"platform"');

  // RepeatCallGuard, Secret Masking, Context Overflow detector, and Slash Commands
  const guard = new RepeatCallGuard();
  expect(guard.check("calculate", '{"expression":"1+1"}').repeated).toBe(false);
  expect(guard.check("calculate", '{"expression":"1+1"}').repeated).toBe(true);

  const secretRes = maskSecretsForCloud(
    "Use key sk-proj-1234567890abcdefghijklmno and token ghp_1234567890abcdefghijklmnop",
  );
  expect(secretRes.maskedCount).toBe(2);
  expect(secretRes.text).toContain("[REDACTED_OPENAI_KEY]");
  expect(secretRes.text).toContain("[REDACTED_GITHUB_TOKEN]");

  expect(isContextOverflowError("request exceeds the available context size")).toBe(true);
  expect(matchSlashCommands("/comp")[0].id).toBe("compact");
  expect(resolveExactSlashCommand("/thinking")?.id).toBe("thinking");
});

test("evaluates Hardware Fit Guard and macOS wired-limit hint", () => {
  const mac16 = buildHardwareProfile(16, true);
  expect(mac16.usableBudgetGb).toBe(10.9);
  expect(wiredLimitCommand(mac16)).toBe("sudo sysctl iogpu.wired_limit_mb=13312");
  expect(evaluateModelFit(6.9, "16k", mac16.usableBudgetGb).status).toBe("fits");
  expect(evaluateModelFit(8.8, "32k-q8q4", mac16.usableBudgetGb).status).toBe("tight");
  expect(evaluateModelFit(16.2, "16k", mac16.usableBudgetGb).status).toBe("swap");

  const mac32 = buildHardwareProfile(32, true);
  expect(evaluateModelFit(16.2, "32k-q8q4", mac32.usableBudgetGb).status).toBe("fits");
});

test("encodes bytes to base64 data URLs for multimodal requests", () => {
  const bytes = new Uint8Array([72, 105, 33]); // "Hi!"
  expect(bytesToBase64(bytes)).toBe("SGkh");
  expect(makeDataUrl(bytes, "image/png")).toBe("data:image/png;base64,SGkh");
});

test("parses prose and fenced code blocks including streaming unclosed fences", () => {
  const sample = "Here is the fix:\n```ts\nconst x = 1;\n```\nDone.";
  const blocks = parseContentBlocks(sample);
  expect(blocks.length).toBe(3);
  expect(blocks[0].type).toBe("text");
  expect(blocks[1].type).toBe("code");
  if (blocks[1].type === "code") {
    expect(blocks[1].lang).toBe("ts");
    expect(blocks[1].content).toBe("const x = 1;");
  }
  expect(blocks[2].type).toBe("text");
  if (blocks[2].type === "text") {
    expect(blocks[2].content).toBe("Done.");
  }

  const streaming = parseContentBlocks("```bash\nllama-server");
  expect(streaming.length).toBe(1);
  expect(streaming[0].type).toBe("code");

  const tableMd = [
    "## 天气",
    "| 城市 | 温度 |",
    "| :--- | :--- |",
    "| 北京 | **25°C** |",
    "| 上海 | `22°C` |",
    "- 第一项",
    "- 第二项",
  ].join("\n");
  const rich = parseContentBlocks(tableMd);
  expect(rich.map((b) => b.type)).toEqual(["heading", "table", "list"]);
  if (rich[1].type === "table") {
    expect(rich[1].headers).toEqual(["城市", "温度"]);
    expect(rich[1].rows.length).toBe(2);
  }
});

test("renders ultra-minimal Stoa workbench and 2-column macOS Settings modal", async () => {
  const app = await open("./App.tsx", { width: 1120, height: 740 });
  // Open 2-column macOS Settings sheet via Lucide Settings icon button
  await app.press("label:Settings");

  // Ensure deterministic English start if host LANG starts with zh
  if (app.texts().includes("通用")) {
    await app.press("English");
  }

  expect(app.texts()).toContain("Back to chat");
  expect(app.texts()).toContain("General");
  expect(app.texts()).toContain("Assistant");
  expect(app.texts()).toContain("Models");
  expect(app.texts()).toContain("Integrations");
  expect(app.texts()).toContain("Privacy & access");
  expect(app.texts()).toContain("Phone & API");
  expect(app.texts()).toContain("Engine & storage");

  // Toggle Language to Chinese and back to English
  await app.press("简体中文");
  expect(app.texts()).toContain("语言");
  expect(app.texts()).toContain("外观");
  await app.press("English");
  expect(app.texts()).toContain("Language");

  // Toggle Appearance segmented control
  await app.press("Light");
  await app.press("Dark");

  // What to do with a message sent during a reply, how steps show, and when to alert
  for (const option of ["Add", "Queue", "Interrupt", "Folded", "In background"]) {
    expect(app.texts()).toContain(option);
  }
  await app.press("Queue");
  expect(app.texts()).toContain("New messages will wait for the current reply");
  await app.press("Add");
  expect(app.texts()).toContain("New messages will be added to the work in progress");

  // Switch to Models tab
  await app.press("Models");
  expect(app.texts()).toContain("Qwen3.5-9B");
  expect(app.texts()).toContain("More models (32 GB+)");

  // Switch to Integrations tab
  await app.press("Integrations");
  expect(app.texts()).toContain("Google Chrome");
  // One place for custom services; the local API has its own section in Phone & API
  expect(app.texts()).toContain("Your own tool services (MCP)");
  expect(app.texts()).not.toContain("Local AI Gateway");
  expect(app.texts()).not.toContain("MCP Server");

  // Switch to Privacy & Access tab
  await app.press("Privacy & access");
  expect(app.texts()).toContain("Before changing files or running commands");

  // Switch to Network & Sync tab
  await app.press("Phone & API");
  expect(app.texts()).toContain("Allow phone connection");

  // Switch to Runtime & Storage tab and verify grouped form controls
  await app.press("Engine & storage");
  expect(app.texts()).toContain("Conversation length");
  expect(app.texts()).toContain("32K Q8");
  await app.press("32K Q8");
  expect(app.texts()).toContain("32K Q8/Q4");
  await app.press("32K Q8/Q4");
  expect(app.texts()).toContain("64K Q4");
  await app.press("64K Q4");
  expect(app.texts()).toContain("16K");

  if (app.texts().includes("Configure")) {
    await app.press("Configure");
  }
  await app.press("N-gram");
  expect(app.texts()).toContain("Draft");
  await app.press("Draft");
  expect(app.texts()).toContain("MTP");
});

test("supports syntax highlighting, custom GGUF specs, full-text search, and mutating tool guard", () => {
  const tokens = tokenizeCode('const n = 42; // answer', "ts");
  expect(tokens.some((t) => t.kind === "keyword" && t.text === "const")).toBe(true);
  expect(tokens.some((t) => t.kind === "number" && t.text === "42")).toBe(true);
  expect(tokens.some((t) => t.kind === "comment")).toBe(true);

  const custom = createCustomModelSpec("/tmp/DeepSeek-R1-Distill-Qwen-7B-Q5_K_M.gguf", 5.2 * 1024 ** 3);
  expect(custom.isCustom).toBe(true);
  expect(custom.quant).toBe("Q5_K_M");
  expect(custom.rssGb).toBe(5.2);

  expect(isMutatingTool("read_text_file")).toBe(false);
  expect(isMutatingTool("write_text_file")).toBe(true);
  expect(isMutatingTool("run_shell")).toBe(true);
  expect(isMutatingTool("run_applescript")).toBe(true);
  expect(WEB_TOOLS.map((t) => t.function.name)).toEqual(["web_search", "fetch_url"]);
  expect(matchSlashCommands("/sum", DEFAULT_CUSTOM_SKILLS).some((c) => c.command === "/summarize")).toBe(true);
  expect(resolveExactSlashCommand("/summarize hello", DEFAULT_CUSTOM_SKILLS)?.command).toBe("/summarize");

  expect(remendStreamingMarkdown("Hello **wor")).toBe("Hello **wor**");
  expect(remendStreamingMarkdown("See [Docs](https://exa")).toBe("See [Docs](https://pending)");
  expect(remendStreamingMarkdown("Run `npm run")).toBe("Run `npm run`");

  let streamed = "";
  const pacer = createStreamPacer((c) => {
    streamed += c;
  }, 16);
  pacer.push("Hello world");
  pacer.flushAll();
  expect(streamed).toBe("Hello world");
});

test("guards workspace queries from web search, caches streaming blocks, formats approvals, and filters connectors", async () => {
  // Workspace / local-code prompts must never trigger web search
  const localPrompts = [
    "当前项目下有哪些东西",
    "分析当前目录下有哪些文件",
    "请帮我读一下 @README.md",
    "run git status",
    "Explain TypeScript generics",
  ];
  for (const userText of localPrompts) {
    const q = await rewriteSearchQuery({
      baseUrl: "http://127.0.0.1:1",
      recentTurns: [],
      userText,
      hasWorkspace: true,
    });
    expect(q).toBe(null);
  }

  // Completed-block prefix caching during streaming
  const first = parseStreamingBlocksCached("Intro paragraph.\n\n```ts\nconst a = 1;\n```\n\nTail");
  const second = parseStreamingBlocksCached("Intro paragraph.\n\n```ts\nconst a = 1;\n```\n\nTail extended");
  expect(first.length).toBe(3);
  expect(second.length).toBe(3);
  expect(second[1].type).toBe("code");

  // Human-in-the-loop approval preview formatter
  expect(formatApprovalDetail("run_shell", JSON.stringify({ command: "npm test" }))).toBe("$ npm test");
  const writePreview = formatApprovalDetail(
    "write_text_file",
    JSON.stringify({ path: "notes.md", content: "line1\nline2" }),
  );
  expect(writePreview).toContain("File: notes.md (2 lines");
  expect(formatApprovalDetail("open_app_or_url", JSON.stringify({ target: "https://example.com" }))).toBe(
    "open https://example.com",
  );
  expect(formatApprovalDetail("write_text_file", "{bad-json")).toBe("{bad-json");

  // Declarative connector catalog filtering
  expect(filterConnectorCatalog(CONNECTOR_CATALOG, "", true).length).toBe(CONNECTOR_CATALOG.length);
  expect(filterConnectorCatalog(CONNECTOR_CATALOG, "", false).some((c) => c.id === "chrome")).toBe(false);
  expect(filterConnectorCatalog(CONNECTOR_CATALOG, "context7", true).map((c) => c.id)).toEqual(["context7"]);
  expect(filterConnectorCatalog(CONNECTOR_CATALOG, "邮件", true).map((c) => c.id)).toEqual(["gmail"]);

  // Post-retrieval relevance gate drops poisoned/unrelated results
  const filtered = filterRelevantResults("天府新区省妇幼怎么样", [
    { title: "Fix Bluetooth problems in Windows", url: "https://microsoft.com", snippet: "Troubleshoot Bluetooth" },
    { title: "GPT-6.3 Astra in GitHub", url: "https://github.com", snippet: "OpenAI model pricing" },
    { title: "四川省妇幼保健院天府院区", url: "https://zh.wikipedia.org", snippet: "位于天府新区，三甲妇幼保健院" },
  ]);
  expect(filtered.length).toBe(1);
  expect(filtered[0].title).toContain("妇幼");

  // HITL fine-grained approval scopes, high-risk detection, line diff, and ask_user tool
  expect(approvalScopeKey("run_shell", JSON.stringify({ command: "git status" })).key).toBe("run_shell:git status");
  expect(approvalScopeKey("run_shell", JSON.stringify({ command: "rm -rf /tmp/foo" })).key).toBe(null);
  expect(assessToolRisk("run_shell", JSON.stringify({ command: "sudo rm -rf /" })).level).toBe("high");
  expect(
    assessToolRisk("write_text_file", JSON.stringify({ path: "../outside.txt", content: "x" }), "/tmp/ws").level,
  ).toBe("high");
  expect(
    assessToolRisk("write_text_file", JSON.stringify({ path: "src/a.ts", content: "x" }), "/tmp/ws").level,
  ).toBe("normal");
  const diff = buildLineDiff("a\nb\nc", "a\nB\nc");
  expect(diff).toContain("- b");
  expect(diff).toContain("+ B");
  expect(CURATED_TOOLS.some((t) => t.function.name === "ask_user")).toBe(true);
  expect(CURATED_TOOLS.some((t) => t.function.name === "edit_file")).toBe(true);
  expect(CURATED_TOOLS.some((t) => t.function.name === "update_plan")).toBe(true);
  expect(isMutatingTool("edit_file")).toBe(true);
  expect(assessToolRisk("edit_file", JSON.stringify({ path: "../escape.ts", old_str: "a", new_str: "b" }), "/tmp/ws").level).toBe("high");

  // Local GGUF matching must NEVER cross-match different models sharing a quant suffix
  const gemma12b = MODELS.find((m) => m.id === "gemma4-12b")!;
  const ministral14b = MODELS.find((m) => m.id === "ministral-3-14b")!;
  const devstral24b = MODELS.find((m) => m.id === "devstral-small-24b")!;
  const gemmaFile = "Gemma4-12B-QAT-Uncensored-HauhauCS-Balanced-Q4_K_M.gguf";
  expect(matchesModelFilename(gemmaFile, gemma12b, false)).toBe(true);
  expect(matchesModelFilename(gemmaFile, ministral14b, false)).toBe(false);
  expect(matchesModelFilename(gemmaFile, devstral24b, false)).toBe(false);

  // JSON locale catalogs must stay 100% key-aligned with en.json and support {{var}} interpolation
  const leafKeys = (node: object, prefix = ""): string[] =>
    Object.entries(node)
      .flatMap(([k, v]) => (v && typeof v === "object" ? leafKeys(v, `${prefix}${k}.`) : [`${prefix}${k}`]))
      .sort();
  const catalogs = { en, zh };
  expect(leafKeys(en).length).toBeGreaterThan(100);
  for (const loc of SUPPORTED_LOCALES) {
    expect(leafKeys(catalogs[loc.code])).toEqual(leafKeys(en));
  }
  expect(tr("en", "models.foundCount", { count: 3 })).toBe("3 found");
  expect(tr("zh", "models.foundCount", { count: 3 })).toBe("已发现 3 个");
  expect(tr("en", "settings.connectedPhonesTitle", { count: 2 })).toBe("Connected Devices (2)");
  expect(tr("zh", "settings.connectedPhonesTitle", { count: 2 })).toBe("已连接手机（2）");

  // LaTeX math parsing & Unicode beautification
  expect(beautifyLatex("\\frac{a}{b} + \\alpha^2 \\le \\infty")).toBe("(a)/(b) + α² ≤ ∞");
  const mathBlocks = parseContentBlocks("Inline $x^2 + \\pi$ and:\n\n$$\\sum_{i=1}^n x_i$$\n");
  expect(mathBlocks.some((b) => b.type === "math")).toBe(true);

  // Leaked XML tool-call sanitizer & Chrome MCP eval output parser
  expect(
    stripLeakedToolCalls("Summary.\n<tool_call><function=web_search><parameter=query>x</parameter></function></tool_call>"),
  ).toBe("Summary.");
  expect(stripLeakedToolCalls("Partial\n<tool_call><function=web_search>")).toBe("Partial");
  const directHits = parseChromeSearchEvalOutput(
    '```json\n[{"title":"News","url":"https://example.com","snippet":"Hello"}]\n```',
  );
  expect(directHits.length).toBe(1);
  expect(directHits[0].url).toBe("https://example.com");
  const doubleEncoded = parseChromeSearchEvalOutput(
    JSON.stringify(JSON.stringify([{ title: "Bing", url: "https://bing.example.com", snippet: "ok" }])),
  );
  expect(doubleEncoded.length).toBe(1);
  expect(doubleEncoded[0].title).toBe("Bing");

  // Workspace read sandbox & sensitive path guard (Prompt Injection defense)
  expect(checkReadPathSecurity("src/app.ts", "/tmp/project").allowed).toBe(true);
  expect(checkReadPathSecurity(".env", "/tmp/project").isSensitive).toBe(true);
  expect(checkReadPathSecurity("../../.ssh/id_rsa", "/tmp/project").isSensitive).toBe(true);
  expect(checkReadPathSecurity("/etc/hosts", "/tmp/project").requiresApproval).toBe(true);
  expect(checkReadPathSecurity("/tmp/project/src/app.ts", undefined).requiresApproval).toBe(true);

  // Cloud Search API fallback returns provider "none" cleanly when unconfigured
  const emptyOutcome = await buildWebGroundingContext("latest AI news", undefined, {
    provider: "none",
    apiKey: "",
  });
  expect(emptyOutcome.provider).toBe("none");
  expect(emptyOutcome.sources.length).toBe(0);

  // Reasoning summary & compact duration helpers
  expect(cleanReasoningText("<signature>abc</signature>\n\n**Plan**\nStep 1")).toBe("**Plan**\nStep 1");
  expect(extractReasoningSummary("**Step 1**: analyze\nmore text\n\n**Step 2**: verify\ndone", true)).toBe(
    "Step 2: verify",
  );
  expect(extractReasoningSummary("**Step 1**: analyze\n\n**Step 2**: verify", false)).toBe(
    "Step 1: analyze",
  );
  expect(formatDurationCompact(4230)).toBe("4.2s");
  expect(formatDurationCompact(75000)).toBe("1m 15s");
  expect(parseContentBlocks("Section A\n\n---\n\nSection B").some((b) => b.type === "hr")).toBe(true);

  // Scoped proactive memory, Artifact preview HTML, and GitHub/Gmail connectors
  expect(extractExplicitMemory("记住：默认使用 TypeScript 严格模式")).toBe("默认使用 TypeScript 严格模式");
  expect(extractExplicitMemory("remember that I prefer concise replies")).toBe("I prefer concise replies");
  const mems = [
    { id: "1", content: "Use TypeScript strict mode", enabled: true, createdAt: 1, scope: "stoa" },
    { id: "2", content: "Cooking recipe notes", enabled: true, createdAt: 2, scope: "other" },
  ];
  expect(selectRelevantMemories(mems, "TypeScript check", "/tmp/stoa", 1)[0].id).toBe("1");
  expect(buildArtifactPreviewHtml({ title: "chart.svg", lang: "svg", content: "<svg/>" }, false)).toContain("<svg/>");
  expect(CONNECTOR_CATALOG.some((c) => c.id === "github")).toBe(true);
  expect(CONNECTOR_CATALOG.some((c) => c.id === "gmail")).toBe(true);
  expect(
    parseWwwAuthenticateResourceMetadata(
      'Bearer resource_metadata="https://api.githubcopilot.com/.well-known/oauth-protected-resource"',
    ),
  ).toBe("https://api.githubcopilot.com/.well-known/oauth-protected-resource");
});

test("a request with a time in it becomes a scheduled task", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1180, height: 760 });
  await app.press("label:Settings");
  if (app.texts().includes("通用")) await app.press("English");
  await app.press("Back to chat");
  expect(app.texts()).toContain(tr("en", "task.newTitle"));

  await app.type(tr("en", "task.newPlaceholder"), "every day at 9am summarize yesterday's changes");
  await app.waitFor(tr("en", "task.scheduleHint"));
  await app.press(`label:${tr("en", "composer.sendMessage")}`);
  await app.press(tr("en", "task.openScheduled"));
  await app.waitUntil(() => app.texts().some((s) => s.toLowerCase().startsWith("summarize yesterday")));
});
