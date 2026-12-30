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

test("thinking is named with the model while it is on", async () => {
  const app = await openApp();
  await app.press("think");
  expect(app.count(`label:${en.task.whereLabel}: ${en.task.runsAuto}, ${en.task.webTag}, ${en.task.thinkTag}`)).toBe(1);
});

test("the permission a CLI really runs with is named with the model", async () => {
  const app = await openApp();
  const shows = () => app.count(`label:${en.task.whereLabel}: ${en.task.runsAuto}, ${en.task.webTag}, Claude Code: auto`) === 1;
  expect(shows()).toBe(false);
  await app.press("use claude");
  expect(shows()).toBe(true);
});

test("steps set to stay folded show one line while it works, until the user opens them", async () => {
  const app = await openApp();
  const steps = () => app.texts().filter((text) => text.includes("src")).length;
  const open = steps();
  await app.press("fold steps");
  expect(steps()).toBeLessThan(open);
  await app.press(`text:${app.texts().find((text) => text.startsWith("cd ~/project"))}`);
  expect(steps()).toBe(open);
});

test("a running command of several long lines stays on one line inside the window", async () => {
  const app = await openApp(860);
  const command = app.texts().find((t) => t.startsWith("cd ~/project"));
  const step = await app.layout(`text:${command}`);
  if (!step) throw new Error("the command is not on screen");
  expect(step.x + step.width <= 860).toBe(true);
  expect(step.height < 30).toBe(true);
});

test("a long step of a plan wraps inside the window", async () => {
  const app = await openApp(860);
  await app.press("plan");
  const title = app.texts().find((t) => t.startsWith("Read every file"));
  const step = await app.layout(`text:${title}`);
  if (!step) throw new Error("the step is not on screen");
  expect(step.x + step.width <= 860).toBe(true);
  expect(step.height > 30).toBe(true);
});

test("a request with a file attached is sent now, as a task would lose the file", async () => {
  const app = await openApp();
  await app.press("type schedule");
  expect(app.texts()).toContain(en.task.scheduleHint);
  await app.press("attach file");
  expect(app.texts().includes(en.task.scheduleHint)).toBe(false);
});

test("the start of the app does not claim that no model is ready", async () => {
  const app = await openApp();
  expect(app.texts()).toContain(en.task.needsModel);
  await app.press("toggle launching");
  expect(app.texts().includes(en.task.needsModel)).toBe(false);
});
