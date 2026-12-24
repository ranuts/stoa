import { expect, open, test } from "nsh/test";
import { buildEngineArgs } from "./src/engine";
import { buildHardwareProfile, evaluateModelFit, wiredLimitCommand } from "./src/fit";
import { compactToolOutput, executeLocalTool, safeCalculate } from "./src/harness";
import { bytesToBase64, makeDataUrl } from "./src/images";
import { parseContentBlocks } from "./src/markdown";
import { MODELS } from "./src/models";

test("builds llama-server CLI args for asymmetric KV, Draft+N-gram, and --cpu-moe", () => {
  const qwen9b = MODELS[0];
  const args9b = buildEngineArgs(
    {
      model: qwen9b,
      port: 8080,
      contextMode: "32k-q8q4",
      ngramSpec: true,
      draftSpec: true,
      cpuMoeOffload: false,
    },
    null,
  );
  expect(args9b).toContain("-ctk");
  expect(args9b).toContain("q8_0");
  expect(args9b).toContain("-ctv");
  expect(args9b).toContain("q4_0");
  expect(args9b).toContain("draft-simple,ngram-simple");
  expect(args9b).toContain("--spec-draft-hf");

  const moe35b = MODELS[4];
  const argsMoe = buildEngineArgs(
    {
      model: moe35b,
      port: 8080,
      contextMode: "16k",
      ngramSpec: true,
      draftSpec: false,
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

test("renders Stoa workbench, MoE catalog, asymmetric KV cycle, and all toggles", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Stoa");
  expect(app.texts()).toContain("Qwen3.5-9B");
  expect(app.texts()).toContain("Qwen3.5-35B-A3B");
  expect(app.texts()).toContain("Quick Ask ⌘⇧K");
  expect(app.texts()).toContain("Draft: OFF");
  expect(app.texts()).toContain("CPU MoE: Auto");
  expect(app.texts()).toContain("16K");

  await app.press("16K");
  expect(app.texts()).toContain("32K Q8");
  await app.press("32K Q8");
  expect(app.texts()).toContain("32K Q8/Q4");

  await app.press("Draft: OFF");
  expect(app.texts()).toContain("Draft: ON");

  await app.press("CPU MoE: Auto");
  expect(app.texts()).toContain("CPU MoE: ON");

  await app.press("JSON: OFF");
  expect(app.texts()).toContain("JSON: ON");

  await app.press("Tools: OFF");
  expect(app.texts()).toContain("Tools (4): ON");
});
