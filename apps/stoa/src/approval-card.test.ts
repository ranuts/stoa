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

for (const size of [
  { platform: "macos", width: 620 },
  { platform: "ios", width: 320 },
] as const) {
  test(`one press refuses, and every answer fits in the card (${size.platform})`, async () => {
    const app = await open("./approval-card.fixture.tsx", { ...size, height: 700 });
    for (const label of [en.task.deny, en.task.allow, en.task.otherWay]) {
      const text = app.layout(`text:${label}`);
      const button = app.layout(`role:button[${label}]`);
      if (!text || !button) throw new Error(`${label} is not on screen`);
      expect(text.height).toBeLessThan(24);
      expect(text.width <= button.width - 16).toBe(true);
      expect(button.x >= 28 && button.x + button.width <= size.width - 28).toBe(true);
    }
    await app.press(en.task.deny);
    expect(app.texts()).toContain("answers danger:deny");
  });
}

test("another way still sends what to do instead, and only then", async () => {
  const app = await open("./approval-card.fixture.tsx", { platform: "macos" });
  await app.press(en.task.otherWay);
  expect(app.texts()).not.toContain(en.task.deny);
  await app.type(en.task.otherWayPlaceholder, "use trash");
  await app.press(en.common.cancel);
  await app.press(en.task.deny);
  expect(app.texts()).toContain("answers danger:deny");
  await app.press(en.task.otherWay);
  await app.type(en.task.otherWayPlaceholder, "use trash");
  await app.press(en.task.otherWaySend);
  expect(app.texts()).toContain("answers danger:deny,plain:deny:use trash");
});
