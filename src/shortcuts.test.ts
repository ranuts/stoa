import { expect, open, test } from "nsh/test";

test("the delete shortcut removes a thread only on the second press", async () => {
  const app = await open("../App.tsx", { platform: "macos" });
  await app.press("New");
  await app.press("text:Local Workbench");
  await app.keyboard.press("mod+backspace");
  await app.wait(100);
  expect(app.count("text:Local Workbench")).toBe(1);
  await app.keyboard.press("mod+backspace");
  await app.wait(100);
  expect(app.count("text:Local Workbench")).toBe(0);
});
