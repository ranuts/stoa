import { expect, open, type OpenOptions, test } from "nsh/test";
import en from "../locales/en.json";

const FINGER = 44;
const openSettings = (options: OpenOptions = {}) =>
  open("./phone-settings.fixture.tsx", { platform: "ios", width: 390, height: 2400, ...options });
type App = Awaited<ReturnType<typeof openSettings>>;

function box(app: App, selector: string) {
  const found = app.layout(selector);
  if (!found) throw new Error(`${selector} is not on screen`);
  return found;
}

test("the row for updates says what it does", async () => {
  const app = await openSettings();
  expect(app.texts()).toContain(en.settings.checkForUpdates);
});

test("a switch is one element as wide as its row, and pressing its words turns it", async () => {
  const app = await openSettings();
  await app.press(en.settings.tabGeneral);
  const row = `label:${en.notify.approvalLabel}`;
  expect(box(app, row).width).toBeGreaterThan(300);
  expect(box(app, row).height >= FINGER).toBe(true);
  const spoken = app.accessibility(row);
  expect(spoken?.role).toBe("switch");
  expect(spoken?.label).toBe(en.notify.approvalLabel);
  expect(spoken?.children ?? []).toEqual([]);
  const before = app.texts()[0];
  await app.press(`text:${en.notify.approvalLabel}`);
  expect(app.texts()[0]).not.toBe(before);
});

test("alerts on the phone speak of the app, not of a window", async () => {
  const app = await openSettings();
  await app.press(en.settings.tabGeneral);
  expect(app.texts()).toContain(en.notify.doneDescPhone);
  expect(app.texts()).not.toContain(en.notify.doneDesc);
});

for (const fontScale of [1, 1.35, 1.95, 3]) {
  test(`choices stay inside their card with text ${fontScale} times as large`, async () => {
    const app = await openSettings({ fontScale, height: 6000 });
    await app.press(en.settings.tabGeneral);
    for (const words of [en.notify.never, en.notify.background, en.notify.always, en.common.themeDark]) {
      const choice = box(app, `label:${words}`);
      // The page's margin and the card's own
      expect(choice.x >= 16 + 16).toBe(true);
      expect(choice.x + choice.width <= 390 - 16 - 16).toBe(true);
      const text = box(app, `text:${words}`);
      expect(text.x + text.width <= choice.x + choice.width + 0.5).toBe(true);
    }
  });
}

test("what is remembered can be switched and added with a finger", async () => {
  const app = await openSettings();
  await app.press(en.settings.tabAssistant);
  const toggle = box(app, "label:Likes short answers");
  expect(toggle.width >= FINGER && toggle.height >= FINGER).toBe(true);
  await app.press("label:Likes short answers");
  expect(app.texts()[0]).toContain("remembered 0");
});

test("a second press is asked for in words that match the button, and for long enough to read", async () => {
  const app = await openSettings({ clock: {} });
  await app.press(en.settings.tabAssistant);
  await app.clock?.pause();
  await app.press(`label:${en.memory.deleteMemory}`);
  await app.clock?.runFor(4500);
  expect(app.texts()).toContain("Delete?");
  await app.clock?.runFor(1000);
  expect(app.texts()).not.toContain("Delete?");
  await app.press(`label:${en.memory.deleteMemory}`);
  await app.press("text:Delete?");
  expect(app.texts()).not.toContain("Likes short answers");
});
