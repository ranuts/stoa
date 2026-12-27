import { expect, open, test } from "nsh/test";

test("a thread deleted with the shortcut can be brought back from the notice", async () => {
  const app = await open("../App.tsx", { platform: "macos" });
  // The shortcut belongs to the text field while that has the focus
  await app.press("label:Settings");
  await app.press("Back to Chat");
  await app.keyboard.press("mod+backspace");
  await app.wait(100);
  expect(app.count("text:Undo")).toBe(1);
  await app.press("text:Undo");
  await app.wait(100);
  expect(app.count("text:Undo")).toBe(0);
});
