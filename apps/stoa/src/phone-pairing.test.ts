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

const LINK_FIELD = "text:stoa://pair?url=...";

async function openPaired(link: string) {
  const app = await openApp();
  await app.press(en.mobileOnboard.desktopTitle);
  await app.press(en.pairing.otherWays);
  await app.type(LINK_FIELD, link);
  await app.press(en.settings.mobilePairBtn);
  return app;
}

test("a link that is not one stays in the field, with the reason under it", async () => {
  const app = await openApp();
  await app.press(en.mobileOnboard.desktopTitle);
  await app.press(en.pairing.otherWays);
  await app.type(LINK_FIELD, "https://example.com");
  await app.press(en.settings.mobilePairBtn);
  expect(app.texts()).toContain(en.remote.invalidPairLink);
  await app.clear("text:https://example.com");
  await app.type(LINK_FIELD, "stoa://pair?url=x&token=y");
  expect(app.texts()).not.toContain(en.remote.invalidPairLink);
  await app.press(en.settings.mobilePairBtn);
  expect(app.texts()).toContain("Mac Studio");
});

test("a computer that does not answer has one word for it, and another while it is tried", async () => {
  const app = await openPaired("stoa://pair?url=asleep");
  expect(app.texts()).toContain(en.remote.cannotReach);
  await app.press(en.mobileNav.retryNowBtn);
  expect(app.texts()).toContain(en.mobileNav.pinConnectingBtn);
  expect(app.texts()).not.toContain(en.remote.cannotReach);
});

test("what it may do is picked from a list, and not everything can be picked on a phone", async () => {
  const app = await openPaired("stoa://pair?url=awake");
  await app.press(en.mobileHub.cardPermission);
  expect(app.texts()).toContain(en.mobileHub.permAutoAtComputer);
  expect(app.texts().join()).not.toContain("permission:");
  expect(app.enabled(`text:${en.composer.permAutoTitle}`)).toBe(false);
  await app.press(en.composer.permReadonlyTitle);
  expect(app.texts().join()).toContain("permission:readonly");
  expect(app.texts()).not.toContain(en.mobileHub.permAutoAtComputer);
  expect(app.texts()).toContain(en.composer.permReadonlyTitle);
});
