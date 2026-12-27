import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openApp = (width = 1280) =>
  open("./task-workbench.fixture.tsx", { platform: "macos", width, height: 820 });

test("the blank page offers examples that fill the composer, gone once there is a draft", async () => {
  const app = await openApp();
  await app.press(en.welcome.starterPolishLabel);
  expect(app.texts()).toContain(`draft ${en.welcome.starterPolishPrompt.trim()}`);
  expect(app.texts().includes(en.welcome.starterDebugLabel)).toBe(false);
});

test("without a model, a subscription on this computer is one press away", async () => {
  const app = await openApp();
  await app.press("Use your Claude Code subscription");
  expect(app.texts()).toContain("used subscription");
});

test("in a narrow window the list and the files take turns", async () => {
  const app = await openApp(860);
  expect(app.texts()).toContain(en.task.openScheduled);
  await app.press(`label:${en.a11y.toggleWorkspaceDock}`);
  expect(app.texts().includes(en.task.openScheduled)).toBe(false);
  await app.press(`label:${en.a11y.toggleSidebar}`);
  expect(app.texts()).toContain(en.task.openScheduled);
});

test("thinking shows next to the composer while it is on", async () => {
  const app = await openApp();
  await app.press("think");
  expect(app.texts().some((text) => text.includes(en.task.thinkTag))).toBe(true);
});

test("steps set to stay folded show one line while it works, until the user opens them", async () => {
  const app = await openApp();
  const steps = () => app.texts().filter((text) => text.includes("src")).length;
  const open = steps();
  await app.press("fold steps");
  expect(steps()).toBeLessThan(open);
  await app.press("role:button[read file src/a.ts]");
  expect(steps()).toBe(open);
});
