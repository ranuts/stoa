import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

test("Return in the model menu picks only what was searched for", async () => {
  const app = await open("./model-menu.fixture.tsx", { platform: "macos", width: 600, height: 800 });
  await app.press("open menu");
  await app.waitFor("Alpha");
  await app.press(en.composer.filterModelsPlaceholder);
  await app.keyboard.press("enter");
  expect(app.shows("picked nothing")).toBe(true);
  await app.type(en.composer.filterModelsPlaceholder, "bet");
  await app.keyboard.press("enter");
  await app.waitFor("picked Beta");
});
