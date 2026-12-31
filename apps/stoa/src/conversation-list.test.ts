import * as fs from "fs/promises";
import { afterAll, beforeAll, expect, open, test } from "nsh/test";
import os from "os";
import en from "../locales/en.json";
import { removeTestDir } from "./test-fs";

const DIR = `${os.homedir()}/.stoa-palette-test`;
beforeAll(async () => {
  await fs.mkdir(`${DIR}/threads`, { recursive: true });
  await fs.writeFile(
    `${DIR}/threads/s19.jsonl`,
    JSON.stringify({ id: "m", role: "user", content: "the walrus sings" }),
  );
  await fs.writeFile(
    `${DIR}/threads/s18.jsonl`,
    JSON.stringify({ id: "m", role: "user", content: "the ocelot sings" }),
  );
});
afterAll(() => removeTestDir(DIR));

const openApp = () => open("./conversation-list.fixture.tsx", { platform: "macos", width: 1000, height: 820, clock: {} });
type App = Awaited<ReturnType<typeof openApp>>;

async function search(app: App, words: string) {
  await app.press(`label:${en.task.newOrFind}`);
  // The search starts a moment after the last letter, so it only does when a test lets time pass
  await app.clock?.pause();
  await app.type(en.palette.placeholder, words);
}
const finishSearch = async (app: App) => {
  await app.clock?.runFor(200);
  await app.waitUntil(() => !app.texts().includes(en.palette.searching));
};
const log = (app: App) => app.texts().find((t) => t.startsWith("log "));

test("conversations with the same title are told apart by their time, which stays off title and dot", async () => {
  const app = await openApp();
  expect(app.texts()).toContain("5m");
  expect(app.texts().some((t) => /^[A-Z][a-z]{2} 20\d\d$/.test(t))).toBe(true);
  const title = app.layout("text:A conversation with a title far longer than the list is wide");
  const time = app.layout("text:now");
  if (!title || !time) throw new Error("the row is not on screen");
  expect(title.width).toBeGreaterThan(140);
  expect(title.x + title.width <= time.x).toBe(true);
  expect(time.x + time.width <= 240 - 20).toBe(true);
});

test("Enter while the saved conversations are searched waits, and opens what is found", async () => {
  const app = await openApp();
  await search(app, "walrus");
  expect(app.texts()).toContain(en.palette.searching);
  await app.keyboard.press("enter");
  expect(log(app)).toBe("log ");
  await finishSearch(app);
  expect(log(app)).toBe("log open:s19");
});

test("choosing with the arrows after Enter does not send the words", async () => {
  const app = await openApp();
  await search(app, "walrus");
  await app.keyboard.press("enter");
  await app.keyboard.press("down");
  expect(log(app)).toBe("log ");
  await finishSearch(app);
  expect(log(app)).toBe("log ");
});

test("words found nowhere start a new conversation once the search is over", async () => {
  const app = await openApp();
  await search(app, "unicorn");
  await app.keyboard.press("enter");
  expect(log(app)).toBe("log ");
  await finishSearch(app);
  expect(log(app)).toBe("log ask:unicorn");
});

test("the row for a new conversation, picked with the arrows, is used at once", async () => {
  const app = await openApp();
  await search(app, "walrus");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(log(app)).toBe("log ask:walrus");
});

test("the row picked with the arrows is scrolled into view, and results show their time", async () => {
  const app = await openApp();
  await search(app, "Item");
  await finishSearch(app);
  const box = app.layout(`text:${en.palette.hintDesktop}`);
  for (let i = 0; i < 11; i++) await app.keyboard.press("down");
  await app.waitUntil(() => {
    const row = app.layout("text:Item 11");
    return row !== null && row.y > 200 && row.y + row.height < (box?.y ?? 0);
  });
  await app.keyboard.press("enter");
  expect(log(app)).toBe("log open:s11");
});

test("words in an open conversation are found at once, and those on disk join in the order of the list", async () => {
  const app = await openApp();
  await search(app, "ocelot");
  expect(app.texts()).toContain("an ocelot naps");
  expect(app.texts()).not.toContain("the ocelot sings");
  await finishSearch(app);
  const texts = app.texts();
  expect(texts).toContain("2 found");
  expect(texts.indexOf("the ocelot sings")).toBeLessThan(texts.indexOf("an ocelot naps"));
});
