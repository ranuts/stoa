import { expect, test } from "nsh/test";
import { buildDynamicTurnReminder, buildStaticSystemPrompt } from "./agent-runner";
import {
  checkReadPathSecurity,
  executeLocalTool,
  isReadOnlyParallelizableTool,
  selectToolsForTurn,
} from "./harness";
import {
  buildModelSpecFromHfFile,
  extractQuantTag,
  parseHfGgufTree,
  parseHfRepoList,
} from "./hf-search";
import {
  parseMcpRegistryJson,
  registryToolsToOpenAI,
  serializeMcpRegistryJson,
  type McpRegistryConnection,
} from "./mcp-registry";
import { extractImplicitMemories, mergeMemories } from "./memory";
import { chunkDocument, cosineSimilarity, fuseRrfRankings, rankChunksBm25 } from "./rag";
import { searchSessionsFullText } from "./storage";
import { buildRecorderArgs } from "./voice";

test("static system prompt preserves KV prefix across minutes while dynamic reminder carries volatile state", () => {
  const t1 = new Date(2026, 11, 25, 10, 5);
  const t2 = new Date(2026, 11, 25, 18, 42);
  const sys1 = buildStaticSystemPrompt("You are Stoa.", t1);
  const sys2 = buildStaticSystemPrompt("You are Stoa.", t2);
  expect(sys1).toBe(sys2);
  expect(sys1).toContain("2026-12-25");
  expect(sys1).not.toContain("10:05");

  const rem = buildDynamicTurnReminder({
    now: t2,
    memories: [{ id: "m1", content: "Prefer TypeScript", enabled: true, createdAt: 1 }],
    workspaceDir: "/tmp/demo",
    workspaceFiles: ["README.md", "src"],
  });
  expect(rem).toContain("<system-reminder>");
  expect(rem).toContain("18:42");
  expect(rem).toContain("Prefer TypeScript");
  expect(rem).toContain("glob_files");
});

test("selectToolsForTurn prunes tools by workspace, readonly mode, platform, and Chrome hint", () => {
  const chromeTools = Array.from({ length: 20 }, (_, i) => ({
    type: "function" as const,
    function: { name: `chrome__tool_${i}`, description: "chrome", parameters: {} },
  }));

  const leanLocal = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "readonly",
    userText: "explain quicksort",
    routeTarget: "local",
    chromeMcpTools: chromeTools,
    platform: "linux",
  });
  const names = leanLocal.map((t) => t.function.name);
  expect(names.includes("write_text_file")).toBe(false);
  expect(names.includes("run_shell")).toBe(false);
  expect(names.includes("search_workspace")).toBe(false);
  expect(names.includes("run_applescript")).toBe(false);
  expect(names.some((n) => n.startsWith("chrome__"))).toBe(false);

  const browserLocal = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: true,
    permissionMode: "ask",
    userText: "check the active Chrome tab screenshot",
    routeTarget: "local",
    chromeMcpTools: chromeTools,
    platform: "macos",
  });
  const bNames = browserLocal.map((t) => t.function.name);
  expect(bNames.includes("search_workspace")).toBe(true);
  expect(bNames.includes("glob_files")).toBe(true);
  expect(bNames.filter((n) => n.startsWith("chrome__")).length).toBe(10);
});

test("read-only workspace tools are parallelizable and respect sensitive path sandbox", async () => {
  expect(isReadOnlyParallelizableTool("search_workspace")).toBe(true);
  expect(isReadOnlyParallelizableTool("glob_files")).toBe(true);
  expect(isReadOnlyParallelizableTool("write_text_file")).toBe(false);

  const envCheck = checkReadPathSecurity("/tmp/ws/.env", "/tmp/ws");
  expect(envCheck.isSensitive).toBe(true);
  expect(envCheck.requiresApproval).toBe(true);

  const missingPattern = await executeLocalTool("glob_files", JSON.stringify({ pattern: "" }));
  expect(missingPattern).toContain("Error:");
});

test("multi-MCP registry parses/serializes mcp.json and namespaces enabled tools", () => {
  const raw = JSON.stringify({
    mcpServers: {
      github: { transport: "http", url: "https://api.githubcopilot.com/mcp/", enabled: true },
      memory: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-memory"],
        disabledTools: ["delete_entity"],
      },
    },
  });
  const entries = parseMcpRegistryJson(raw);
  expect(entries.length).toBe(2);
  expect(entries[1].transport).toBe("stdio");

  const roundTrip = parseMcpRegistryJson(serializeMcpRegistryJson(entries));
  expect(roundTrip.length).toBe(2);
  expect(roundTrip[0].url).toBe("https://api.githubcopilot.com/mcp/");

  const conns: McpRegistryConnection[] = [
    {
      id: "memory",
      name: "memory",
      transport: "stdio",
      status: "connected",
      tools: [
        { name: "create_entity", description: "Create", inputSchema: {} },
        { name: "delete_entity", description: "Delete", inputSchema: {} },
      ],
    },
  ];
  const openAi = registryToolsToOpenAI(conns, entries);
  expect(openAi.length).toBe(1);
  expect(openAi[0].function.name).toBe("mcp_memory__create_entity");
});

test("HuggingFace GGUF search parsers extract repos, quant tags, and ModelSpec", () => {
  const repos = parseHfRepoList([
    { id: "unsloth/Qwen3-8B-GGUF", downloads: 120000, likes: 350 },
  ]);
  expect(repos.length).toBe(1);
  expect(repos[0].id).toBe("unsloth/Qwen3-8B-GGUF");

  const files = parseHfGgufTree("unsloth/Qwen3-8B-GGUF", [
    { path: "mmproj-F16.gguf", size: 500_000_000 },
    { path: "Qwen3-8B-Q4_K_M.gguf", lfs: { size: 5_000_000_000 } },
    { path: "Qwen3-8B-IQ4_XS.gguf", lfs: { size: 4_500_000_000 } },
  ]);
  expect(files.length).toBe(2);
  expect(files[0].quant).toBe("IQ4_XS");
  expect(extractQuantTag("model-Q8_0.gguf")).toBe("Q8_0");

  const spec = buildModelSpecFromHfFile(files[1]);
  expect(spec.hfRepo).toBe("unsloth/Qwen3-8B-GGUF");
  expect(spec.quant).toBe("Q4_K_M");
  expect(spec.rssGb).toBeGreaterThan(4);
});

test("structure-aware RAG preserves fenced code blocks and fuses BM25 + vector via RRF", () => {
  const md = `# Overview\nIntro paragraph about Stoa.\n\n\`\`\`ts\nexport function magicKvCache() {\n  return 42;\n}\n\`\`\`\n\n# Footer\nExtra notes.`;
  const chunks = chunkDocument(md, 160, 20, "doc.md");
  expect(chunks.some((c) => c.text.includes("export function magicKvCache()") && c.text.includes("return 42;"))).toBe(true);

  const bm25 = rankChunksBm25(chunks, "magicKvCache");
  expect(bm25[0].chunk.text).toContain("magicKvCache");

  expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
  expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);

  const fused = fuseRrfRankings([2, 0, 1], [1, 2, 0]);
  expect(fused[0]).toBe(2);
});

test("implicit memory extraction, deduplication, lazy session search, and voice args work", () => {
  const extracted = extractImplicitMemories("以后请用 TypeScript 写示例代码。", "好的", "stoa");
  expect(extracted.length).toBe(1);
  expect(extracted[0].scope).toBe("stoa");

  const mergedOnce = mergeMemories([], extracted);
  const mergedTwice = mergeMemories(mergedOnce, extracted);
  expect(mergedTwice.length).toBe(1);

  const lazyHit = searchSessionsFullText(
    [
      {
        id: "s-lazy",
        title: "Old Thread",
        messages: [],
        messagesLoaded: false,
        searchSnippet: "kv cache quantization benchmark results",
      },
    ],
    "quantization",
  );
  expect(lazyHit.length).toBe(1);

  expect(buildRecorderArgs("/opt/homebrew/bin/rec", "/tmp/a.wav", "macos")).toContain("/tmp/a.wav");
  expect(buildRecorderArgs("/opt/homebrew/bin/ffmpeg", "/tmp/a.wav", "macos")).toContain("avfoundation");
  expect(buildRecorderArgs("ffmpeg", "a.wav", "windows")).toContain("dshow");
});
