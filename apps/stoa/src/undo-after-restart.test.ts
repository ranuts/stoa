import * as fs from "fs/promises";
import { effect } from "nsh";
import { afterEach, beforeEach, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import en from "../locales/en.json";
import { countLines, isFileUndone } from "./components/task/ChangedFiles";
import { registerDesktopPush } from "./controllers/desktop-push";
import { createReplyActions } from "./controllers/reply-actions";
import {
  backupsRevision,
  captureWriteBackup,
  hasUndoableBackup,
  isBackupLoading,
  loadBackups,
  saveWriteBackup,
  undoFileWrite,
} from "./harness/hitl";
import { messageWork } from "./message-work";
import { toRemoteSessions } from "./remote-sessions";
import { createAppStore, makeSession } from "./store/useAppStore";
import { changedFiles } from "./task-state";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ChatMessage, Session, ToolCallRecord } from "./types";

const previousDataDir = process.dataDir;
let root = "";
let seq = 0;
beforeEach(async () => {
  root = `${previousDataDir || os.homedir()}/stoa-restart-test-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(`${root}/ws`, { recursive: true });
  setDataDir(`${root}/data`);
});
afterEach(async () => {
  setDataDir(previousDataDir);
  await removeTestDir(root);
});

const pathOf = (name: string) => `${root}/ws/${name}`;
const read = (name: string) => fs.readFile(pathOf(name), "utf8");

/** Writes a file the way the tool does, with its backup. */
async function write(name: string, content: string): Promise<ToolCallRecord> {
  const args = JSON.stringify({ path: pathOf(name), content });
  const call: ToolCallRecord = { id: `restart-${seq++}`, name: "write_text_file", args, result: "OK", status: "done" };
  const backup = await captureWriteBackup(call.name, args);
  await fs.writeFile(pathOf(name), content);
  await saveWriteBackup("s", call.id, backup!);
  return call;
}

/** Another data folder with the same files is what a new process sees. */
async function restart(): Promise<void> {
  const next = `${root}/data-${seq++}`;
  await fs.rename(process.dataDir!, next);
  setDataDir(next);
}

const threadOf = (toolCalls: ToolCallRecord[]): Session => {
  const deliverables: ChatMessage["deliverables"] = changedFiles({ toolCalls }).map((f) => ({
    path: f.path,
    action: "edited",
    toolCallId: f.writes[0].id,
    timestamp: 1,
  }));
  const reply: ChatMessage = { id: "m", role: "assistant", content: "Done", toolCalls, deliverables };
  return { ...makeSession("t"), id: "s", workspaceDir: `${root}/ws`, messages: [reply] };
};

function desk(toolCalls: ToolCallRecord[]) {
  const store = createAppStore(false);
  store.locale.set("en");
  store.sessions.set([threadOf(toolCalls)]);
  const actions = createReplyActions({
    store,
    ensureMessagesLoaded: async () => true,
    updateSession: () => undefined,
    isFolderTaken: () => false,
    commits: {
      offer: async () => null,
      commit: async () => ({ hash: "", branch: "" }),
      openPr: async () => "",
    },
  });
  return { store, actions };
}

test("the first thing done after a restart can be an undo, also of the last of many writes", async () => {
  await fs.writeFile(pathOf("a.txt"), "first");
  const writes: ToolCallRecord[] = [];
  for (let i = 0; i < 30; i++) writes.push(await write("a.txt", `v${i}`));
  await restart();
  expect((await undoFileWrite(writes[29].id)).code).toBe("restored");
  expect(await read("a.txt")).toBe("v28");
  await restart();
  expect((await undoFileWrite(writes[29].id)).code).toBe("undone");
});

test("right after a restart a phone gets the files that can be undone, and can undo them", async () => {
  await fs.writeFile(pathOf("a.txt"), "old");
  const calls = [await write("a.txt", "new"), await write("b.txt", "b")];
  await restart();
  const looking = desk(calls);
  await looking.actions.look("s", "m");
  expect(looking.store.workActions().m.undoable).toEqual([pathOf("a.txt"), pathOf("b.txt")]);

  await restart();
  const undoing = desk(calls);
  expect(await undoing.actions.undo("s", "m", pathOf("a.txt"))).toEqual({
    text: en.task.undone.replace("{{count}}", "1"),
  });
  expect(await read("a.txt")).toBe("old");
  const { undoable, undone } = undoing.store.workActions().m;
  expect([undoable, undone]).toEqual([[pathOf("b.txt")], [pathOf("a.txt")]]);
});

test("a diff sent before the backups are read is made again with the earlier text", async () => {
  await fs.writeFile(pathOf("a.txt"), "same\nold");
  const session = threadOf([await write("a.txt", "same\nnew")]);
  await restart();
  const sentFile = () =>
    toRemoteSessions([session], ["s"], [{ sessionId: "s", messageId: "m" }], 2 * 1024 * 1024)[0].messages[0]?.work?.files[0];
  const seen: Array<{ revision: number; diff: string }> = [];
  effect(() => {
    seen.push({ revision: backupsRevision(), diff: sentFile()?.diff ?? "" });
  });
  expect([seen[0].diff.includes("- old"), sentFile()?.lines]).toEqual([false, undefined]);
  for (let i = 0; i < 100 && !seen.at(-1)?.diff.includes("- old"); i++) await new Promise((r) => setTimeout(r, 10));
  expect(seen.at(-1)?.diff).toContain("- old\n+ new");
  expect(seen.at(-1)?.revision === seen[0].revision).toBe(false);
  expect(sentFile()?.lines).toEqual({ added: 1, removed: 1 });
});

test("a backup that cannot be read, or is not there, is waited for no longer than the others", async () => {
  const broken = await write("a.txt", "a");
  const fine = await write("b.txt", "b");
  await fs.writeFile(`${process.dataDir}/undo/s.${broken.id}.json`, "{");
  await restart();
  let isLoading = false;
  effect(() => {
    isLoading = isBackupLoading(broken.id);
  });
  expect(isLoading).toBe(true);
  await loadBackups([broken.id, "never-saved", fine.id]);
  expect([broken.id, "never-saved", fine.id].map(hasUndoableBackup)).toEqual([false, false, true]);
  expect([broken.id, "never-saved", fine.id].some(isBackupLoading)).toBe(false);
  for (let i = 0; i < 100 && isLoading; i++) await new Promise((r) => setTimeout(r, 10));
  expect(isLoading).toBe(false);
  expect((await undoFileWrite(broken.id)).code).toBe("no_backup");
});

test("a file written while the earlier backups are looked for can be undone like them", async () => {
  const earlier: ToolCallRecord[] = [];
  for (let i = 0; i < 10; i++) earlier.push(await write(`f${i}.txt`, "x"));
  await restart();
  expect(hasUndoableBackup(earlier[0].id)).toBe(false);
  const now = await write("a.txt", "a");
  expect(hasUndoableBackup(now.id)).toBe(true);
  await loadBackups([now, ...earlier].map((c) => c.id));
  expect([now, ...earlier].every((c) => hasUndoableBackup(c.id))).toBe(true);
  expect((await undoFileWrite(now.id)).code).toBe("removed");
  expect((await undoFileWrite(now.id)).code).toBe("undone");
});

test("lines are counted the same however often, for every kind of write and also once undone", async () => {
  await fs.writeFile(pathOf("a.txt"), "one\ntwo\nthree");
  const rewrite = await write("a.txt", "one\n2\nthree\nfour");
  const created = await write("b.txt", "x\ny");
  const step = (name: string, args: Record<string, string>): ToolCallRecord => ({
    id: `restart-${seq++}`,
    name,
    args: JSON.stringify(args),
    result: "ok",
  });
  const cases: Array<[ToolCallRecord, { added: number; removed: number }]> = [
    [rewrite, { added: 2, removed: 1 }],
    [created, { added: 2, removed: 0 }],
    [step("write_text_file", { path: "/c", content: "x" }), { added: 0, removed: 0 }],
    [step("edit_file", { path: "/d", old_str: "a\nb", new_str: "a\nc\nd" }), { added: 2, removed: 1 }],
    [step("Edit", { file_path: "/e", old_string: "a", new_string: "" }), { added: 0, removed: 1 }],
    [step("Write", { file_path: "/f", content: "x" }), { added: 0, removed: 0 }],
  ];
  const check = () => {
    for (const [call, lines] of cases) {
      const session = threadOf([call]);
      expect(countLines(changedFiles(session.messages[0]))).toEqual(lines);
      const isCounted = lines.added + lines.removed > 0;
      expect(messageWork(session.messages[0]).files[0].lines).toEqual(isCounted ? lines : undefined);
    }
  };
  check();
  check();
  await restart();
  // Not known yet, and not remembered as such
  expect(countLines(changedFiles({ toolCalls: [{ ...rewrite }] }))).toEqual({ added: 0, removed: 0 });
  await loadBackups(cases.map(([call]) => call.id));
  check();
  expect((await undoFileWrite(rewrite.id)).ok).toBe(true);
  expect(isFileUndone(changedFiles({ toolCalls: [rewrite] })[0])).toBe(true);
  check();
  cases[0][0] = { ...rewrite, undone: true };
  check();
  // The same step with another text is another record
  const longer = { ...cases[3][0], args: JSON.stringify({ path: "/d", old_str: "a", new_str: "a\nb\nc\nd" }) };
  expect(countLines(changedFiles({ toolCalls: [longer] }))).toEqual({ added: 3, removed: 0 });
});

test("a phone that looks at a reply right after a restart is sent the whole diff once the backups are read", async () => {
  await fs.writeFile(pathOf("a.txt"), "same\nold");
  const session = threadOf([await write("a.txt", "same\nnew")]);
  await restart();
  const store = createAppStore(false);
  store.sessions.set([session]);
  store.remoteThreadIds.set(["s"]);
  store.remoteOpenWorks.set([{ sessionId: "s", messageId: "m" }]);
  store.phoneAccess.set(true);
  store.gatewayRunning.set(true);
  const diffs: string[] = [];
  registerDesktopPush({
    store,
    send: ({ sessions }) => {
      if (sessions) diffs.push(sessions[0].messages[0]?.work?.files[0]?.diff ?? "");
    },
  });
  for (let i = 0; i < 300 && !diffs.at(-1)?.includes("- old"); i++) await new Promise((r) => setTimeout(r, 10));
  expect(diffs.at(-1)).toContain("- old\n+ new");
  store.gatewayRunning.set(false);
});
