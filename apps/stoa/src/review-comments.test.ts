import * as fs from "fs/promises";
import { expect, open, test, type App } from "nsh/test";
import os from "os";
import process from "process";
import en from "../locales/en.json";
import { commentsMessage, reviewLines } from "./components/workspace/review";
import { captureWriteBackup, saveWriteBackup, undoFileWrite } from "./harness/hitl";
import { removeTestDir, setDataDir } from "./test-fs";

const t = en.changes;
const line = (text: string) => `label:${t.comment}: ${text}`;
const input = `text:${t.commentPlaceholder}`;
const openPanel = () => open("./review-comments.fixture.tsx", { platform: "macos", width: 1200, height: 900 });

async function comment(app: App, on: string, text: string) {
  await app.press(line(on));
  await app.keyboard.press("escape");
  await app.press(line(on));
  await app.type(input, text);
  await app.keyboard.press("enter");
}

test("comments on several files go out as one message and are then gone", async () => {
  const app = await openPanel();
  await app.press("label:src/a.ts");
  await comment(app, "+ const a = 2", "use 3");
  await app.press("label:b.ts");
  await comment(app, "- let b", "keep this");
  expect(app.texts()).toContain("Comments: 2");
  await app.press(t.commentSend);
  expect(app.texts()).toContain(
    `sent ${t.commentIntro}\n\n/work/src/a.ts\n> + const a = 2\n\nuse 3\n\n/work/b.ts\n> - let b\n\nkeep this`,
  );
  expect(app.shows(t.commentSend)).toBe(false);
  expect(app.shows("text:use 3")).toBe(false);
});

test("Esc leaves only the comment being written", async () => {
  const app = await openPanel();
  await app.press("label:src/a.ts");
  await app.press(line("+ const a = 2"));
  await app.type(input, "never mind");
  await app.keyboard.press("escape");
  expect(app.shows("text:never mind")).toBe(false);
  expect(app.shows(t.commentSend)).toBe(false);
  expect(app.texts()).toContain("escapes 0");
  await app.keyboard.press("escape");
  expect(app.texts()).toContain("escapes 1");
});

test("a comment can be written, changed and removed; another line does not lose the draft", async () => {
  const app = await openPanel();
  await app.press("label:src/a.ts");
  await app.press(line("- const a = 1"));
  await app.type(input, "why");
  await app.keyboard.press("escape");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.type(input, "bigger");
  await app.press(line("- const a = 1"));
  expect(app.texts()).toContain("Comments: 1");
  await app.keyboard.press("escape");
  await app.press(t.commentEdit);
  await app.type("text:bigger", " number");
  await app.keyboard.press("enter");
  expect(app.shows("text:bigger number")).toBe(true);
  expect(app.texts()).toContain("Comments: 1");
  await app.press(t.commentRemove);
  expect(app.shows("text:bigger number")).toBe(false);
  expect(app.shows(t.commentSend)).toBe(false);
});

test("a comment stays with its conversation, and with its file when the line is gone", async () => {
  const app = await openPanel();
  await app.press("label:src/a.ts");
  await comment(app, "+ const a = 2", "use 3");
  await app.press("switch");
  expect(app.shows(line("+ const a = 2"))).toBe(true);
  expect(app.shows("text:use 3")).toBe(false);
  await app.press("switch");
  expect(app.shows("text:use 3")).toBe(true);
  await app.press("rewrite");
  expect(app.shows(line("+ const a = 2"))).toBe(false);
  expect(app.shows("text:+ const a = 2")).toBe(true);
  expect(app.shows("text:use 3")).toBe(true);
});

test("a long diff is built in parts and can be read to its end", async () => {
  const app = await openPanel();
  const rows = () => app.texts().filter((x) => x.startsWith("+ row "));
  expect(rows().length).toBe(400);
  await app.press("Show more (600 lines left)");
  await app.press("Show more (200 lines left)");
  expect(rows().at(-1)).toBe("+ row 1000");
});

test("a line number is given only while the file is known to be as it was written", async () => {
  const previousDataDir = process.dataDir;
  const dir = `${previousDataDir || os.homedir()}/.stoa-review-test-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(dir, { recursive: true });
  try {
    const path = `${dir}/a.txt`;
    const old = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    await fs.writeFile(path, old.join("\n"));
    const content = old.map((l) => (l === "line 9" ? "changed" : l)).join("\n");
    const write = { id: "numbered", name: "write_text_file", args: JSON.stringify({ path, content }), result: "OK" };
    setDataDir(`${dir}/data`);
    const backup = await captureWriteBackup(write.name, write.args);
    await fs.writeFile(path, content);
    await saveWriteBackup("s", write.id, backup!);
    const file = { path, writes: [write] };
    const message = () => {
      const comments = reviewLines(file)
        .filter((l) => l.key !== null)
        .map((l) => ({ path, key: l.key ?? "", line: l.text, text: "x" }));
      return commentsMessage(comments, new Map([[path, file]]), "en");
    };
    expect(message()).toContain(`${path}\n> - line 9`);
    expect(message()).toContain(`${path}:9\n> + changed`);
    await undoFileWrite(write.id);
    expect(message()).not.toContain(`${path}:9`);
  } finally {
    setDataDir(previousDataDir);
    await removeTestDir(dir);
  }
});
