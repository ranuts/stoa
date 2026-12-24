import { expect, open, test } from "nsh/test";
import { buildEngineArgs } from "./src/engine";
import { buildHardwareProfile, evaluateModelFit, wiredLimitCommand } from "./src/fit";
import { compactToolOutput, executeLocalTool, safeCalculate } from "./src/harness";
import { bytesToBase64, makeDataUrl } from "./src/images";
import { parseContentBlocks } from "./src/markdown";
import { mcpToolsToOpenAI } from "./src/mcp";
import { MODELS } from "./src/models";
import { applyLocalRagIfLong, compactConversationHistory } from "./src/rag";
import { recommendRoute } from "./src/router";

test("auto-router selects vision, hard logic, cloud, and fast daily tiers", () => {
  expect(recommendRoute("read this screenshot", true).suggestedModelId).toBe("gemma4-e4b");
  expect(recommendRoute("fix async race condition bug", false).enableThinking).toBe(true);
  expect(recommendRoute("x".repeat(15000), false).suggestedRoute).toBe("cloud");
  expect(recommendRoute("rewrite EUR to USD", false).enableThinking).toBe(false);
});

test("local RAG compacts massive prompts and rolling compaction trims old turns", () => {
  const filler = "General architecture notes about frontend rendering. ".repeat(120);
  const needle = "The exact x2t-wasm bundle size is 6.6 MB after brotli compression. ";
  const bigPrompt = `${filler}\n${needle}\n${filler}\nQuestion: What is the x2t-wasm bundle size?`;

  const rag = applyLocalRagIfLong(bigPrompt);
  expect(rag.compacted).toBe(true);
  expect(rag.prompt).toContain("6.6 MB");
  expect(rag.prompt.length).toBeLessThan(bigPrompt.length);

  const longHistory = Array.from({ length: 12 }, (_, i) => ({
    id: `m-${i}`,
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: `Turn ${i}: ` + "detail ".repeat(220),
  }));
  const compacted = compactConversationHistory(longHistory, 5000, 4);
  expect(compacted.length).toBe(5);
  expect(compacted[0].id).toBe("rolling-digest");
});

test("builds llama-server CLI args for 64K Q4, Draft, native MTP, --cpu-moe, and --slot-save-path", () => {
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
  expect(blocks[2].content).toBe("Done.");

  const streaming = parseContentBlocks("```bash\nllama-server");
  expect(streaming.length).toBe(1);
  expect(streaming[0].type).toBe("code");
});

test("renders Stoa workbench with Auto-Route, Local RAG, KV Slot, and MLX toggles", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Stoa");
  expect(app.texts()).toContain("Auto-Route: ON");
  expect(app.texts()).toContain("Local RAG: ON");
  expect(app.texts()).toContain("Save KV");
  expect(app.texts()).toContain("Load KV");
  expect(app.texts()).toContain("16K");

  await app.press("Auto-Route: ON");
  expect(app.texts()).toContain("Auto-Route: OFF");

  await app.press("Local RAG: ON");
  expect(app.texts()).toContain("Local RAG: OFF");

  await app.press("16K");
  expect(app.texts()).toContain("32K Q8");
  await app.press("32K Q8");
  expect(app.texts()).toContain("32K Q8/Q4");
  await app.press("32K Q8/Q4");
  expect(app.texts()).toContain("64K Q4");

  await app.press("Spec: N-gram");
  expect(app.texts()).toContain("Spec: Draft");
  await app.press("Spec: Draft");
  expect(app.texts()).toContain("Spec: MTP");

  await app.press("Eco: OFF");
  expect(app.texts()).toContain("Eco: ON");

  await app.press("Idle: 10m");
  expect(app.texts()).toContain("Idle: OFF");
});
