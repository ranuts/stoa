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
