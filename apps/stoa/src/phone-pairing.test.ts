import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openApp = () => open("./phone-pairing.fixture.tsx", { platform: "ios" });

test("the first screen offers the computer, and a cloud API as the quiet alternative", async () => {
  const app = await openApp();
  await app.press(en.mobileOnboard.cloudTitle);
  expect(app.texts()).toContain("log cloud");
  await app.press(en.mobileOnboard.desktopTitle);
  expect(app.texts()).toContain(en.pairing.scanTitle);
});

test("connecting starts with scanning; the code and its warning are behind other ways", async () => {
  const app = await openApp();
  await app.press(en.mobileOnboard.desktopTitle);
  expect(app.texts().includes(en.settings.pairPinLabel)).toBe(false);
  await app.press(en.pairing.otherWays);
  expect(app.texts()).toContain(en.settings.pairPinLabel);
  expect(app.texts()).toContain(en.pairing.pinWarning);
  await app.press(en.mobileNav.pinConnectBtn);
  expect(app.texts()).toContain(`log ${en.mobileNav.pinIpMissing}`);
});

test("a link opened from outside names the host and what it replaces, and can be refused", async () => {
  const app = await openApp();
  await app.press(en.mobileOnboard.desktopTitle);
  await app.press(en.settings.backToChat);
  const texts = app.texts().join("\n");
  expect(texts).toContain("relay.example.com");
  expect(texts).toContain("This replaces the saved connection to “Mac Studio”.");
  await app.press(en.pairing.confirmConnect);
  expect(app.texts()).toContain("log consent:true");
});
