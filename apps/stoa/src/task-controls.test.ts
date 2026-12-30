import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

test("without a model the button asks for one, and says how it goes about risky steps", async () => {
  const app = await open("./task-controls.fixture.tsx", { platform: "macos", width: 500, height: 200 });
  expect(app.texts()).toContain(en.task.pickModel);
  expect(app.count(`label:${en.task.whereLabel}: ${en.task.pickModel}, ${en.task.permShortAuto}`)).toBe(1);
});
