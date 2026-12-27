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
