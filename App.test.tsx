import { expect, open, test } from "nsh/test";

test("renders Stoa workbench, model catalog, and runtime toggles", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Stoa");
  expect(app.texts()).toContain("Qwen3.5-9B");
  expect(app.texts()).toContain("Gemma4-12B-QAT");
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
