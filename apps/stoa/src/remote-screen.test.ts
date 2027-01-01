import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const words = en.remote;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function typePassword(isLocked: boolean) {
  const app = await open("./remote-screen.fixture.tsx", { platform: "ios", width: 390, height: 844 });
  if (isLocked) await app.press("lock");
  await app.press("open");
  await app.press(`label:${words.passwordModeToggle}`);
  await app.type(words.passwordPlaceholder, "secret");
  await app.press(words.unlockSend);
  return app;
}

test("Enter follows a typed password once the computer has taken it", async () => {
  const app = await typePassword(false);
  await wait(200);
  expect(app.texts()).toContain("log secret");
  await wait(500);
  expect(app.texts()).toContain("log secret,Enter");
});

test("the button that wakes the computer is tall enough for a finger", async () => {
  const app = await open("./remote-screen.fixture.tsx", { platform: "ios", width: 390, height: 844 });
  await app.press("open");
  await app.waitFor(words.wakeAndRetry);
  const button = app.accessibility(`role:button[${words.wakeAndRetry}]`);
  expect(button?.name).toBe(words.wakeAndRetry);
  expect((app.layout(`role:button[${words.wakeAndRetry}]`)?.height ?? 0) >= 44).toBe(true);
});

test("a refused password is not followed by Enter, and stays to be sent again", async () => {
  const app = await typePassword(true);
  await wait(700);
  expect(app.texts()).toContain("log secret");
  expect(app.texts()).toContain(`notice ${words.screenLocked}`);
  await app.press(words.unlockSend);
  await wait(100);
  expect(app.texts()).toContain("log secret,secret");
});
