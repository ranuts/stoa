import * as fs from "fs/promises";
import { effect } from "nsh";
import { afterEach, beforeEach, expect, open, test } from "nsh/test";
import os from "os";
import process from "process";
import en from "../locales/en.json";
import { undoFile, writeDiff } from "./components/task/ChangedFiles";
import {
  hasUndoableBackup,
  isEarlierTextMissing,
  isTooLargeToUndo,
  MAX_BACKUP_BYTES,
  undoFileWrite,
} from "./harness/hitl";
import { deletePersistedThread } from "./storage";
import { removeTestDir, setDataDir } from "./test-fs";
import { executeSingleToolCall, type SingleToolExecutionContext } from "./harness/tool-loop";
import { changedFiles } from "./task-state";
import type { ToolCallRecord } from "./types";

const previousDataDir = process.dataDir;
let root = "";
let restarts = 0;
beforeEach(async () => {
  root = `${previousDataDir || os.homedir()}/stoa-undo-test-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(`${root}/ws`, { recursive: true });
  setDataDir(`${root}/data`);
});
afterEach(async () => {
  setDataDir(previousDataDir);
  await removeTestDir(root);
});

let seq = 0;
/** Runs one tool call the way a reply does. */
async function call(name: string, args: Record<string, string>, sessionId = "thread"): Promise<ToolCallRecord> {
  const executedTools: ToolCallRecord[] = [];
  const ctx: SingleToolExecutionContext = {
    sessionId,
    assistantMsgId: "m",
    permissionMode: "auto",
    workspaceDir: `${root}/ws`,
    chromeMcpConn: null,
    contextTokens: 32_000,
    executedTools,
    publishedArtifacts: [],
    nextId: (prefix) => `${prefix}-undo-${seq++}`,
    updateSession: () => undefined,
    requestToolApproval: async () => ({ decision: "allow-once" }),
    requestAskUser: async () => "",
    onUpdatePlan: () => undefined,
    onRecordDeliverable: () => undefined,
  };
  await executeSingleToolCall(ctx, { id: "call_0", name, args: JSON.stringify(args) }, { repeated: false });
  return executedTools[0];
}
const read = (name: string) => fs.readFile(`${root}/ws/${name}`, "utf8");

/** Another data folder with the same files is what a new process sees. */
async function restart(): Promise<void> {
  const next = `${root}/data-${++restarts}`;
  await fs.rename(process.dataDir!, next);
  setDataDir(next);
}
async function eventually(check: () => boolean): Promise<boolean> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  return check();
}

test("a failed edit offers no undo, so later work by hand is safe", async () => {
  await fs.writeFile(`${root}/ws/a.txt`, "old");
  const failed = await call("edit_file", { path: "a.txt", old_str: "missing", new_str: "x" });
  expect(failed.result).toContain("Error");
  expect(hasUndoableBackup(failed.id)).toBe(false);
  await fs.writeFile(`${root}/ws/a.txt`, "by hand");
  expect((await undoFileWrite(failed.id)).ok).toBe(false);
  expect(await read("a.txt")).toBe("by hand");
});

test("after a restart a rewritten file still shows what changed and can be undone once", async () => {
  await fs.writeFile(`${root}/ws/a.txt`, "same\nold");
  const write = await call("write_text_file", { path: "a.txt", content: "same\nnew" });
  await restart();
  expect(await eventually(() => hasUndoableBackup(write.id))).toBe(true);
  expect(writeDiff(write, 40)).toContain("- old\n+ new");
  expect((await undoFileWrite(write.id)).ok).toBe(true);
  expect(await read("a.txt")).toBe("same\nold");

  await fs.writeFile(`${root}/ws/a.txt`, "same\nnew");
  await restart();
  expect(await eventually(() => writeDiff(write, 40).includes("- old"))).toBe(true);
  expect(hasUndoableBackup(write.id)).toBe(false);
});

test("after a restart undo still refuses a file that changed since", async () => {
  await fs.writeFile(`${root}/ws/a.txt`, "old");
  const edit = await call("edit_file", { path: "a.txt", old_str: "old", new_str: "new" });
  await restart();
  expect(await eventually(() => hasUndoableBackup(edit.id))).toBe(true);
  await fs.writeFile(`${root}/ws/a.txt`, "by hand");
  expect((await undoFileWrite(edit.id)).ok).toBe(false);
  expect(await read("a.txt")).toBe("by hand");
});

test("deleting a thread removes its backups and only those", async () => {
  const mine = await call("write_text_file", { path: "a.txt", content: "a" }, "gone");
  const other = await call("write_text_file", { path: "b.txt", content: "b" }, "gone-not");
  await deletePersistedThread("gone");
  expect(hasUndoableBackup(mine.id)).toBe(false);
  expect(hasUndoableBackup(other.id)).toBe(true);
  expect((await fs.readdir(`${process.dataDir}/undo`)).length).toBe(1);
});

test("a branch keeps the undo it shares with a deleted thread, until it is deleted too", async () => {
  await fs.writeFile(`${root}/ws/a.txt`, "old");
  const write = await call("write_text_file", { path: "a.txt", content: "new" }, "origin");
  const own = await call("write_text_file", { path: "b.txt", content: "b" }, "origin");
  await fs.mkdir(`${process.dataDir}/threads`, { recursive: true });
  const line = JSON.stringify({ id: "m", role: "assistant", content: "", toolCalls: [write] });
  await fs.writeFile(`${process.dataDir}/threads/branch.jsonl`, `${line}\n`);
  await deletePersistedThread("origin");
  expect([hasUndoableBackup(write.id), hasUndoableBackup(own.id)]).toEqual([true, false]);
  await restart();
  expect(await eventually(() => hasUndoableBackup(write.id))).toBe(true);
  expect((await undoFileWrite(write.id)).ok).toBe(true);
  expect(await read("a.txt")).toBe("old");
  await deletePersistedThread("branch");
  expect(await fs.readdir(`${process.dataDir}/undo`)).toEqual([]);
});

test("a write works without undo when its backup cannot be saved", async () => {
  await fs.mkdir(process.dataDir!, { recursive: true });
  await fs.writeFile(`${process.dataDir}/undo`, "in the way");
  const write = await call("write_text_file", { path: "a.txt", content: "new" });
  expect(write.result).toContain('"ok":true');
  expect(await read("a.txt")).toBe("new");
  expect(hasUndoableBackup(write.id)).toBe(false);
});

test("a file that is too large says so instead of offering undo", async () => {
  await fs.writeFile(`${root}/ws/big.txt`, "x".repeat(MAX_BACKUP_BYTES + 1));
  const write = await call("write_text_file", { path: "big.txt", content: "small" });
  expect([hasUndoableBackup(write.id), isTooLargeToUndo(write.id)]).toEqual([false, true]);
  await restart();
  expect(await eventually(() => isTooLargeToUndo(write.id))).toBe(true);
  expect(isEarlierTextMissing(write.id)).toBe(true);

  await fs.writeFile(`${root}/ws/big.txt`, `old ${"x".repeat(MAX_BACKUP_BYTES)}`);
  const edit = await call("edit_file", { path: "big.txt", old_str: "old", new_str: "new" });
  expect([isTooLargeToUndo(edit.id), isEarlierTextMissing(edit.id)]).toEqual([true, false]);
});

test("a rewritten file that was too large does not pass for a new one", async () => {
  const app = await open("./large-rewrite.fixture.tsx", { platform: "macos", width: 900, height: 900 });
  await app.press(en.task.seeChanges);
  const notes = () => app.texts().filter((text) => text === en.changes.earlierTextMissing).length;
  for (let i = 0; i < 100 && notes() < 2; i++) await new Promise((r) => setTimeout(r, 10));
  expect(notes()).toBe(2);
});

test("after a restart many files on screen are each read once, and undoing takes back all of them", async () => {
  const writes: ToolCallRecord[] = [];
  for (let i = 0; i < 40; i++) {
    await fs.writeFile(`${root}/ws/f${i}.txt`, `old ${i}`);
    writes.push(await call("write_text_file", { path: `f${i}.txt`, content: `new ${i}` }));
  }
  await restart();
  let looks = 0;
  let undoable = 0;
  effect(() => {
    looks++;
    undoable = writes.filter((w) => hasUndoableBackup(w.id)).length;
  });
  expect(await eventually(() => undoable === 40)).toBe(true);
  await new Promise((r) => setTimeout(r, 150));
  expect(looks).toBeLessThan(10);
  for (const file of changedFiles({ toolCalls: writes })) expect(await undoFile(file)).toBe(true);
  for (let i = 0; i < 40; i++) expect(await read(`f${i}.txt`)).toBe(`old ${i}`);
});

test("a file written many times goes back to its first state, also right after a restart", async () => {
  await fs.writeFile(`${root}/ws/a.txt`, "first");
  const writes: ToolCallRecord[] = [];
  for (let i = 0; i < 30; i++) writes.push(await call("write_text_file", { path: "a.txt", content: `v${i}` }));
  await restart();
  await eventually(() => hasUndoableBackup(writes[0].id));
  const [file] = changedFiles({ toolCalls: writes });
  expect(await undoFile(file)).toBe(true);
  expect(await read("a.txt")).toBe("first");
});

test("a write that cannot be undone is not reported as undone", async () => {
  const [file] = changedFiles({ toolCalls: [{ id: "x", name: "Write", args: '{"file_path":"/a","content":"b"}', result: "ok" }] });
  expect(await undoFile(file)).toBe(false);
});

test("the card of a reply says when its files are back as they were", async () => {
  const app = await open("./undo-card.fixture.tsx", { platform: "macos", width: 900, height: 700 });
  const shows = (text: string) => eventually(() => app.texts().includes(text));
  expect(await shows("ready")).toBe(true);
  await app.press("discarded");
  expect(await shows("Discarded. Files not kept: 2")).toBe(true);
  await app.press(en.task.seeChanges);
  expect(app.texts().includes(en.task.undoAll)).toBe(false);
  await app.press("kept");
  expect(await shows(en.task.undoAll)).toBe(true);
  await app.press(en.task.undoAll);
  expect(await shows("Undone. Files back as they were: 2")).toBe(true);
  expect(app.texts().includes(en.task.undoAll)).toBe(false);
  await app.press("read");
  expect(await shows("old old")).toBe(true);
});
