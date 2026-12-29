import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openApp = () => open("./escape-modes.fixture.tsx", { platform: "macos", width: 1280, height: 820 });

test("Esc leaves the selection of several conversations and stops nothing", async () => {
  const app = await openApp();
  await app.press("mark");
  await app.press(en.sidebar.selectAll);
  expect(app.texts()).toContain("stops 0 marked 2 title Alpha");
  await app.keyboard.press("escape");
  expect(app.texts()).toContain("stops 0 marked off title Alpha");
  await app.keyboard.press("escape");
  expect(app.texts()).toContain("stops 1 marked off title Alpha");
});

test("a title being typed survives a reply being written, and Esc only gives up the rename", async () => {
  const app = await openApp();
  const status = () => app.texts().find((text) => text.startsWith("stops"));
  const type = async () => {
    await app.press("rename");
    await app.type(`label:${en.sidebar.renameThread}`, " two");
    await new Promise((r) => setTimeout(r, 400));
  };
  await type();
  await app.keyboard.press("escape");
  expect(status()).toBe("stops 0 marked off title Alpha");
  await type();
  await app.keyboard.press("enter");
  expect(status()).toBe("stops 0 marked off title Alpha two");
});

test("away from the end of a conversation, one press goes back to it", async () => {
  const app = await openApp();
  const button = `label:${en.a11y.scrollToLatestMessage}`;
  await app.press("add long reply");
  await app.waitUntil(() => app.texts().includes("line 59"));
  expect(app.count(button)).toBe(0);
  await app.scroll("line 59", -900);
  await app.waitUntil(() => app.count(button) === 1);
  await app.press(button);
  await app.waitUntil(() => app.count(button) === 0 && app.texts().includes("line 59"));
});

test("a long conversation that shows its start offers the way to its end before anyone scrolls", async () => {
  const app = await openApp();
  await app.press("lengthen reply");
  await app.waitUntil(() => app.count(`label:${en.a11y.scrollToLatestMessage}`) === 1);
});
