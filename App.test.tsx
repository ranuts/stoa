import { expect, open, test } from "nsh/test";
import { bytesToBase64, makeDataUrl } from "./src/images";
import { parseContentBlocks } from "./src/markdown";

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

test("renders Stoa workbench, multimodal controls, and runtime toggles", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Stoa");
  expect(app.texts()).toContain("Qwen3.5-9B");
  expect(app.texts()).toContain("Gemma4-12B-QAT");
  expect(app.texts()).toContain("Quick Ask ⌘⇧K");
  expect(app.texts()).toContain("+ Img");
  expect(app.texts()).toContain("Paste");
  expect(app.texts()).toContain("Thinking: OFF");
  expect(app.texts()).toContain("KV Cache: ON");
  expect(app.texts()).toContain("16K");

  await app.press("Deep Think");
  expect(app.texts()).toContain("Thinking: ON");

  await app.press("KV Cache: ON");
  expect(app.texts()).toContain("KV Cache: OFF");

  await app.press("16K");
  expect(app.texts()).toContain("32K Q8");

  await app.press("+ New");
  expect(app.texts()).toContain("Thread 2");
});
