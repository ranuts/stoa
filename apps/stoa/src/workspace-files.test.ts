import * as fs from "fs/promises";
import { expect, open, test } from "nsh/test";
import { noticeDuration } from "./notice-duration";
import { tr } from "./i18n";
import { describeToolCall } from "./components/ToolActivityTimeline";
import { removeTestDir } from "./test-fs";
import { filePart } from "./workspace-files";
import { PANEL_DIR } from "./workspace-files.shared";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

const openPanel = (saveFile: () => Promise<string | null> = async () => null) =>
  open("./workspace-files.fixture.tsx", {
    platform: "macos",
    width: 1000,
    height: 12_000,
    modules: { "nsh/desktop": { "FileDialog.saveFile": saveFile } },
  });

async function withFiles(files: Record<string, string>, run: () => Promise<void>) {
  try {
    await fs.mkdir(`${PANEL_DIR}/zz-folder`, { recursive: true });
    await Promise.all(Object.entries(files).map(([name, text]) => fs.writeFile(`${PANEL_DIR}/${name}`, text)));
    await run();
  } finally {
    await removeTestDir(PANEL_DIR);
  }
}

test("a big folder shows its folders first and says how much is left out", async () => {
  const files = Object.fromEntries(Array.from({ length: 305 }, (_, i) => [`file-${1000 + i}`, ""]));
  await withFiles(files, async () => {
    const app = await openPanel();
    await app.waitFor("zz-folder");
    expect(app.texts().indexOf("zz-folder") < app.texts().indexOf("file-1000")).toBe(true);
    expect(app.shows("6 more are not shown")).toBe(true);
  });
});

test("a preview shows far more than a screen, and says which lines when that is not all", async () => {
  await withFiles({ "short.txt": lines(200), "long.txt": lines(5000) }, async () => {
    const app = await openPanel();
    await app.waitFor("short.txt");
    await app.press("short.txt");
    await app.waitFor(`text:${lines(200)}`);
    expect(app.texts().some((t) => t.startsWith("Lines "))).toBe(false);
    await app.press("long.txt");
    await app.waitFor("Lines 1–1000 of 5000");
  });
});

test("a part of a file starts where asked and cuts an endless line", () => {
  expect(filePart("a\nb\nc", 2)).toEqual({ lines: ["b", "c"], from: 2, to: 3, total: 3, isLineCut: false });
  const endless = filePart("x".repeat(100_000));
  expect([endless.isLineCut, endless.lines[0].length, endless.total]).toEqual([true, 40_000, 1]);
});

test("a save that fails says why, and one that is cancelled says nothing", async () => {
  const cancelled = await openPanel();
  await cancelled.press("Artifact");
  await cancelled.press("Save…");
  await cancelled.wait(50);
  expect(cancelled.shows("notice ")).toBe(true);
  const failing = await openPanel(async () => {
    throw new Error("disk is full");
  });
  await failing.press("Artifact");
  await failing.press("Save…");
  await failing.waitFor("notice Could not save the file: disk is full");
});

test("a phone that controls a computer turns thinking on and off, as only that is sent", async () => {
  const app = await openPanel();
  await app.press("open sheet");
  await app.press("label:Thinking effort: ON");
  expect(app.shows("label:Thinking effort: OFF")).toBe(true);
  expect(app.texts()).not.toContain("High");
});

test("a command is shown as it is, and a tool's name as words", () => {
  const title = (name: string) => describeToolCall({ id: "1", name, args: "{}" }, "en").verb;
  expect(title("python3 my_long_script.py --in_dir=a_b")).toBe("python3 my_long_script.py --in_dir=a_b");
  expect(title("my_long_script.py")).toBe("my_long_script.py");
  expect(title("some_new_tool")).toBe("some new tool");
});

test("notices stay as long as it takes to read them", () => {
  expect(noticeDuration("Saved")).toBe(3500);
  expect(noticeDuration("x".repeat(200))).toBe(14_500);
  expect(noticeDuration("字".repeat(60))).toBe(13_500);
  expect(noticeDuration("x".repeat(5000))).toBe(30_000);
});

test("one of something is not counted in the plural", () => {
  expect(tr("en", "tools.completedSteps", { count: 1 })).toBe("Completed 1 step");
  expect(tr("en", "tools.completedSteps", { count: 2 })).toBe("Completed 2 steps");
  expect(tr("zh", "process.stepsSuffix", { count: 1 })).toBe("1 项操作");
});
