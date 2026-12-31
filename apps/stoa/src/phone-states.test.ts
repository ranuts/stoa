import { expect, open, type OpenOptions, test } from "nsh/test";
import en from "../locales/en.json";

const openApp = (options: OpenOptions = {}) => open("./phone-states.fixture.tsx", { platform: "ios", ...options });
const named = (text: string) => text.replace("{{name}}", "Studio");
const OLDER = en.sidebar.moreOnComputer.replace("{{count}}", "7");

test("a computer that is being reached is not called unreachable", async () => {
  const app = await openApp();
  expect(app.texts()).toContain(named(en.mobileHub.connectingBar));
  expect(app.texts()).not.toContain(en.task.retry);
  await app.press("lose it");
  expect(app.texts()).toContain(named(en.mobileHub.desktopOfflineBar));
  expect(app.texts()).not.toContain(named(en.mobileHub.connectingBar));
});

test("a conversation the computer cannot send says why and can be asked for again", async () => {
  const app = await openApp();
  await app.press("lose it");
  expect(app.texts()).toContain("The computer is off");
  await app.press(en.task.retry);
  expect(app.texts()).toContain("retries 1");
  await app.press("reach it");
  expect(app.texts()).not.toContain("The computer is off");
});

test("the list says in words what state each conversation is in, and that older ones are not here", async () => {
  const app = await openApp();
  await app.press("open list");
  const texts = app.texts();
  for (const state of [en.mobileHub.sidebarNeedsApproval, en.mobileHub.sidebarGenerating, en.home.failed, en.home.unread]) {
    expect(texts.filter((t) => t === state).length).toBe(1);
  }
  expect(texts).toContain(OLDER);
});

test("a search that is over says that older conversations were not searched", async () => {
  const app = await openApp();
  await app.press("open search");
  expect(app.texts()).not.toContain(OLDER);
  await app.type(en.palette.placeholderPhone, "zebra");
  await app.waitFor(OLDER);
});

test("search on the phone shows the recent conversations first, then what can be done, in the whole height", async () => {
  const app = await openApp();
  await app.press("open search");
  const texts = app.texts();
  const recent = texts.indexOf(en.palette.recentThreads);
  expect(recent).toBeGreaterThan(-1);
  expect(texts.indexOf(en.palette.quickActions)).toBeGreaterThan(recent);
  expect(texts.slice(recent)).toContain(en.mobileHub.sidebarNeedsApproval);
  expect(texts).not.toContain(en.palette.hintDesktop);
  expect(app.layout(`text:${en.palette.actionSettings}`)?.clipped).toBe(false);
});

test("search on the phone ends above the keyboard", async () => {
  const app = await openApp({ keyboardHeight: 336 });
  await app.press("open search");
  await app.type(en.palette.placeholderPhone, "Item");
  const first = app.layout("text:Item asks");
  expect(first !== null && first.y + first.height < 844 - 336).toBe(true);
});

test("nothing is chosen on the phone until words are typed, and Enter then opens what was found", async () => {
  const app = await openApp();
  await app.press("open search");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("opened none");
  await app.type(en.palette.placeholderPhone, "broke");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("opened broke");
});

test("the row for web search says whether it is on", async () => {
  const app = await openApp();
  await app.press("open search");
  expect(app.texts()).toContain(en.common.on);
  await app.press(en.composer.webSearchMenu);
  await app.press("open search");
  expect(app.texts()).toContain(en.common.off);
});

for (const fontScale of [1, 1.95]) {
  test(`the title bar holds its two lines with text ${fontScale} times as large`, async () => {
    const top = 59;
    const app = await openApp({ fontScale, safeArea: { top, bottom: 34, left: 0, right: 0 } });
    const menu = app.layout(`label:${en.a11y.toggleSidebar}`);
    const title = app.layout("text:Item read");
    const status = app.layout(`text:${named(en.mobileHub.connectingBar)}`);
    const bar = app.layout(`label:${en.a11y.chooseDesktopModel}`);
    if (!menu || !title || !status || !bar) throw new Error("the title bar is not on screen");
    expect(title.y >= top).toBe(true);
    expect(status.y + status.height <= bar.y + bar.height).toBe(true);
    if (fontScale === 1) expect(bar.height).toBe(44);
  });
}

test("the way to the conversations of the terminal takes a second line for large text", async () => {
  const app = await openApp({ fontScale: 1.95 });
  const words = app.layout("text:open list");
  await app.press("open list");
  const terminal = app.layout(`text:${en.terminal.title}`);
  expect((terminal?.height ?? 0) > (words?.height ?? Infinity) * 1.5).toBe(true);
});
