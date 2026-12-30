import { expect, open, test } from "nsh/test";
import { createCardDrafts } from "./card-drafts";
import en from "../locales/en.json";

const openApp = () => open("./answer-drafts.fixture.tsx", { platform: "macos", width: 700, height: 700 });

test("a half written answer is still there after a look at another conversation", async () => {
  const app = await openApp();
  await app.type(en.task.answerPlaceholder, "The second one");
  await app.press("switch conversation");
  expect(app.texts()).not.toContain("Which folder (q1)?");
  await app.press("switch conversation");
  await app.press(en.common.reply);
  expect(app.texts()).toContain("answers q1:The second one");
  // The next question starts empty
  expect(app.texts()).toContain("Which folder (q2)?");
  expect(app.texts()).not.toContain(en.common.reply);
});

test("so is what a request should do instead", async () => {
  const app = await openApp();
  await app.press(en.task.otherWay);
  await app.type(en.task.otherWayPlaceholder, "Use the docs folder");
  await app.press("switch conversation");
  await app.press("switch conversation");
  await app.press(en.task.otherWaySend);
  expect(app.texts()).toContain("answers a1:deny:Use the docs folder");
});

test("an answer is kept for a card that comes back, and old ones make room", () => {
  const drafts = createCardDrafts<string>();
  for (let i = 0; i <= 20; i++) drafts.set(`q${i}`, `answer ${i}`);
  expect([drafts.of("q0"), drafts.of("q1"), drafts.of("q20"), drafts.of(undefined)]).toEqual([
    undefined,
    "answer 1",
    "answer 20",
    undefined,
  ]);
});
