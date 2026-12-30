import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const words = en.terminal;
const openPhone = () => open("./terminal-list.fixture.tsx", { platform: "ios", width: 390, height: 844 });

test("a conversation of the terminal is found, asked for once and shown when it is there", async () => {
  const app = await openPhone();
  await app.press("show");
  expect(app.texts()).toContain(words.loading);
  await app.press("answer");
  expect(app.texts()).toContain("app · Claude Code");
  await app.type(words.filter, "SITE");
  expect(app.texts()).not.toContain("Fix login");
  await app.press("Write docs");
  expect(app.texts()).toContain(words.opening);
  await app.press("Write docs");
  await app.press("arrive");
  expect(app.texts()).toContain("log list_terminal_sessions open_terminal_session:t1 opened:t1");
  expect(app.texts()).not.toContain(words.title);
});

test("one that cannot be opened can be pressed again, and a failed list can be read again", async () => {
  const app = await openPhone();
  await app.press("show");
  await app.press("fail");
  expect(app.texts()).toContain(words.listFailed);
  await app.press(en.task.retry);
  await app.press("answer");
  await app.press("Fix login");
  await app.press("told why not");
  expect(app.texts()).not.toContain(words.opening);
  expect(app.texts()).toContain(words.title);
});

test("a few conversations are listed without a filter", async () => {
  const app = await openPhone();
  await app.press("show");
  await app.press("answer few");
  expect(app.texts()).toContain("Fix login");
  expect(app.texts()).not.toContain(words.filter);
  await app.press("answer");
  await app.type(words.filter, "login");
  expect(app.texts()).not.toContain("Write docs");
});

test("a filter in use stays when the newer list is short", async () => {
  const app = await openPhone();
  await app.press("show");
  await app.press("answer");
  await app.type(words.filter, "login");
  await app.press("answer few");
  expect(app.texts()).toContain("Fix login");
  await app.type(words.filter, "");
  expect(app.texts()).not.toContain(words.filter);
});
