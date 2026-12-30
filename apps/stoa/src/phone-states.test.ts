import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openApp = () => open("./phone-states.fixture.tsx", { platform: "ios" });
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
  await app.type(en.palette.placeholder, "zebra");
  await app.waitFor(OLDER);
});
