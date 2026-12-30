import { type App, expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openPage = () => open("./scheduled-page.fixture.tsx", { platform: "macos", width: 900, height: 1000 });
const L = en.scheduled;

/** Typing adds to what is there, so the time offered goes first. */
async function setTime(app: App, time: string) {
  await app.type(`label:${L.timeLabel}`, "");
  for (let i = 0; i < 6; i++) await app.keyboard.press("backspace");
  await app.type(`label:${L.timeLabel}`, time);
}

test("a daily task runs at the time the person chose", async () => {
  const app = await openPage();
  await app.press(L.newTask);
  await app.type(L.titlePlaceholder, "News");
  await app.type(L.promptPlaceholder, "Read the news");
  await setTime(app, "25:00");
  expect(app.texts()).toContain(L.timeInvalid);
  await expect(app.press(L.saveTask)).rejects.toThrow(/disabled/);
  await setTime(app, "18:30");
  await app.press(L.saveTask);
  expect(app.texts()).toContain("saved News | every 1440 | at 1110 | on undefined | in undefined");
  expect(app.texts()).toContain("Daily at 18:30");
});

test("a template that reads a folder asks for one before it is added", async () => {
  const app = await openPage();
  await app.press("Check project changes");
  expect(app.texts()).toContain(L.folderNeeded);
  await expect(app.press(L.saveTask)).rejects.toThrow(/disabled/);
  await app.press(L.pickFolder);
  await app.waitFor("/Users/me/project");
  await app.press(L.saveTask);
  expect(app.texts()).toContain(
    "saved Check project changes | every 240 | at undefined | on undefined | in /Users/me/project",
  );
  expect(app.texts()).toContain("project");
});

test("a task of an older version says that its folder is missing, and can be put right", async () => {
  const app = await openPage();
  await app.press("add old");
  expect(app.texts()).toContain(L.folderMissing);
  await app.press("label:Edit Old draft");
  await app.press(L.pickFolder);
  await app.waitFor("/Users/me/project");
  await app.press(L.saveTask);
  // It goes on at the time of day it ran at before
  expect(app.texts()).toContain("saved Old draft | every 1440 | at 1110 | on undefined | in /Users/me/project");
  expect(app.texts().includes(L.folderMissing)).toBe(false);
});

test("changing the time of a weekly task keeps its day", async () => {
  const app = await openPage();
  await app.press("add weekly");
  await app.press("label:Edit Weekly");
  await setTime(app, "8:15");
  await app.press(L.saveTask);
  expect(app.texts()).toContain("saved Weekly | every 10080 | at 495 | on 5 | in undefined");
});
