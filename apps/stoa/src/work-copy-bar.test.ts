import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const words = en.workCopy;

test("a phone says what the computer is doing with the copy until it is done", async () => {
  const app = await open("./work-copy-bar.fixture.tsx", { platform: "ios", width: 390, height: 844 });
  await app.press(words.merge);
  expect(app.texts()).toContain(words.merging);
  expect(app.texts()).not.toContain(words.merge);
  await app.press("told");
  await app.press(words.discard);
  await app.press(words.discard);
  expect(app.texts()).toContain(words.discarding);
  await app.press("told");
  expect(app.texts()).toContain(words.merge);
});
