import { expect, open, test } from "nsh/test";
import { buildHardwareProfile, evaluateModelFit } from "./src/fit";
import { compactToolOutput, executeLocalTool, safeCalculate } from "./src/harness";
import { bytesToBase64, makeDataUrl } from "./src/images";
import { parseContentBlocks } from "./src/markdown";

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

test("evaluates Hardware Fit Guard across 16 GB and 32 GB machines", () => {
  const mac16 = buildHardwareProfile(16, true);
  expect(mac16.usableBudgetGb).toBe(10.9);
  expect(evaluateModelFit(6.9, false, mac16.usableBudgetGb).status).toBe("fits");
  expect(evaluateModelFit(8.8, false, mac16.usableBudgetGb).status).toBe("fits");
  expect(evaluateModelFit(8.8, true, mac16.usableBudgetGb).status).toBe("tight");
  expect(evaluateModelFit(12.0, false, mac16.usableBudgetGb).status).toBe("swap");

  const mac32 = buildHardwareProfile(32, true);
  expect(evaluateModelFit(12.0, true, mac32.usableBudgetGb).status).toBe("fits");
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

test("renders Stoa workbench, Harness toggles, Local/Cloud routing, and Fit Guard", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Stoa");
  expect(app.texts()).toContain("Local");
  expect(app.texts()).toContain("Cloud");
  expect(app.texts()).toContain("Qwen3.5-9B");
  expect(app.texts()).toContain("Gemma4-12B-QAT");
  expect(app.texts()).toContain("Quick Ask ⌘⇧K");
  expect(app.texts()).toContain("+ Img");
  expect(app.texts()).toContain("Paste");
  expect(app.texts()).toContain("Thinking: OFF");
  expect(app.texts()).toContain("KV Cache: ON");
  expect(app.texts()).toContain("JSON: OFF");
  expect(app.texts()).toContain("Tools: OFF");
  expect(app.texts()).toContain("16K");

  await app.press("JSON: OFF");
  expect(app.texts()).toContain("JSON: ON");

  await app.press("Tools: OFF");
  expect(app.texts()).toContain("Tools (4): ON");

  await app.press("Cloud");
  expect(app.texts()).toContain("CLOUD FALLBACK (OPENAI-COMPAT)");

  await app.press("Local");
  await app.press("Deep Think");
  expect(app.texts()).toContain("Thinking: ON");

  await app.press("KV Cache: ON");
  expect(app.texts()).toContain("KV Cache: OFF");

  await app.press("16K");
  expect(app.texts()).toContain("32K Q8");

  await app.press("+ New");
  expect(app.texts()).toContain("Thread 2");
});
