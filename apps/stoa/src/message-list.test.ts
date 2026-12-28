import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openPhone = () =>
  open("./message-list.fixture.tsx", { platform: "ios", width: 390, height: 844 });

test("on a phone a long press on a reply offers its actions, under the name of its model", async () => {
  const app = await openPhone();
  expect(await app.count(`label:${en.common.regenerate}`)).toBe(0);
  await app.longPress("text:Two things.");
  expect(app.texts()).toContain("Claude Sonnet 4.5");
  expect(app.texts()).toContain(en.common.regenerate);
  await app.press(en.common.regenerate);
  expect(app.texts()).toContain("log regenerate:a1");
});

test("on a phone a long press on a request offers to edit it, not to regenerate it", async () => {
  const app = await openPhone();
  await app.longPress("text:What is missing?");
  const visible = app.texts();
  expect(visible).toContain(en.common.copy);
  expect(visible).toContain(en.chatExtra.selectText);
  expect(visible).toContain(en.chatExtra.editMessage);
  expect(visible).toContain(en.common.cancel);
  expect(visible).not.toContain(en.common.regenerate);
  await app.press(en.chatExtra.editMessage);
  expect(app.texts()).toContain(en.common.saveAndBranch);
});

test("text can still be selected on a phone, until the user is done", async () => {
  const app = await openPhone();
  await app.longPress("text:Two things.");
  await app.press(en.chatExtra.selectText);
  await app.press(en.chatExtra.selectDone);
  expect(app.texts().includes(en.chatExtra.selectDone)).toBe(false);
});

test("the answer follows its request closely", async () => {
  const app = await openPhone();
  const request = await app.layout("text:What is missing?");
  const answer = await app.layout("text:Two things.");
  if (!request || !answer) throw new Error("a message is not on screen");
  expect(answer.y - (request.y + request.height)).toBeLessThan(56);
});

test("on a computer the actions stay visible as buttons", async () => {
  const app = await open("./message-list.fixture.tsx", { platform: "macos", width: 1000, height: 800 });
  await app.press(`label:${en.common.regenerate}`);
  expect(app.texts()).toContain("log regenerate:a1");
  expect(app.texts()).toContain("Claude Sonnet 4.5");
});

test("a table has no size label, and only drawable code can be previewed", async () => {
  const app = await open("./message-list.fixture.tsx", { platform: "macos", width: 1000, height: 900 });
  expect(app.texts().some((text) => /\d ×/.test(text))).toBe(false);
  expect(await app.count(`text:${en.task.preview}`)).toBe(1);
});

test("on a phone a page in a code block can be previewed", async () => {
  const app = await openPhone();
  await app.press(`label:${en.a11y.openInArtifacts}`);
  expect(app.texts()).toContain("log preview:html.html");
});
