import { expect, open, test } from "nsh/test";

test("a thread deleted with the shortcut can be brought back from the notice", async () => {
  const app = await open("../App.tsx", { platform: "macos" });
  // The shortcut belongs to the text field while that has the focus
  await app.press("label:Settings");
  await app.press("Back to chat");
  await app.keyboard.press("mod+backspace");
  await app.wait(100);
  expect(app.count("text:Undo")).toBe(1);
  await app.press("text:Undo");
  await app.wait(100);
  expect(app.count("text:Undo")).toBe(0);
});

for (const cover of ["Settings", "Scheduled tasks"]) {
  test(`the shortcut deletes nothing behind ${cover}`, async () => {
    const app = await open("../App.tsx", { platform: "macos" });
    await app.press(`label:${cover}`);
    await app.keyboard.press("mod+backspace");
    await app.wait(100);
    expect(app.count("text:Undo")).toBe(0);
  });
}

test("⌘/ lists the shortcuts and Esc closes the list", async () => {
  const app = await open("../App.tsx", { platform: "macos" });
  await app.keyboard.press("mod+/");
  await app.waitFor("⌃Tab");
  await app.keyboard.press("escape");
  await app.wait(50);
  expect(app.texts()).not.toContain("⌃Tab");
});
