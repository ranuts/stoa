import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

test("keys do not allow a dangerous step; pressing its button does", async () => {
  const app = await open("./approval-card.fixture.tsx", { platform: "macos" });
  await app.keyboard.press("cmd+enter");
  expect(app.texts()).toContain("answers ");
  await app.press(en.task.allow);
  expect(app.texts()).toContain("answers danger:allow-once");
  await app.keyboard.press("cmd+enter");
  expect(app.texts()).toContain("answers danger:allow-once,plain:allow-once");
});

for (const platform of ["macos", "ios"] as const) {
  test(`over another page the same cards ask in the user's words (${platform})`, async () => {
    const app = await open("./ask-sheet.fixture.tsx", { platform });
    const shown = app.texts().join("\n");
    expect(shown).toContain(en.task.askShell);
    expect(shown).toContain(en.task.riskShell);
    expect(shown).not.toContain("run_shell");
    expect(shown).not.toContain("Destructive or privileged");
    await app.press(en.task.allow);
    await app.press("Docs");
    expect(app.texts()).toContain("answers approval:allow-once,question:Docs");
  });
}
