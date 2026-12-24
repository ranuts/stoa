import { expect, open, test } from "nsh/test";

test("renders Stoa workbench and switches presets", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Stoa");
  expect(app.texts()).toContain("Thinking: OFF");
  expect(app.texts()).toContain("KV Cache: ON");

  await app.press("Deep Think");
  expect(app.texts()).toContain("Thinking: ON");

  await app.press("KV Cache: ON");
  expect(app.texts()).toContain("KV Cache: OFF");

  await app.press("+ New");
  expect(app.texts()).toContain("Thread 2");
});
