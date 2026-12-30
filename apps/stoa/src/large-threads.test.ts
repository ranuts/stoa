import * as fs from "fs/promises";
import { afterEach, beforeEach, describe, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { attachmentNamesIn } from "./attachment-files";
import { deleteSessionsWithUndo, finishPendingDeletes } from "./controllers/session-actions";
import {
  forgetSavedThread,
  hydrateSessionMessages,
  loadPersistedState,
  onStorageProblem,
  savePersistedState,
  searchThreadFiles,
  type PersistedState,
  type StorageProblem,
} from "./storage";
import {
  cleanupOrphanAttachments,
  cleanupUnusedThreadParts,
  IncompleteBackupError,
  inspectStorageUsage,
  readThreadsBackup,
  saveThreadsBackupFile,
} from "./storage-maintenance";
import { createAppStore, hydrateAppStore, snapshotAppStore } from "./store/useAppStore";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ChatMessage, ImageAttachment, Session } from "./types";

const MB = 1024 * 1024;
const picture = (fill: string): ImageAttachment => ({
  id: `img-${fill}`,
  name: "p.png",
  mimeType: "image/png",
  dataUrl: `data:image/png;base64,${fill.repeat(9000)}`,
});
const message = (id: string, content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "user",
  content,
  ...more,
});
/** Messages of 1 MiB each. */
const long = (count: number, from = 0): ChatMessage[] =>
  Array.from({ length: count }, (_, i) => message(`m${from + i}`, `text ${from + i} `.padEnd(MB, "x")));
const thread = (id: string, messages: ChatMessage[], more: Partial<Session> = {}): Session => ({
  id,
  title: `Title of ${id}`,
  updatedAt: 1000,
  messages,
  messagesLoaded: true,
  ...more,
});

describe("Large threads and backups", () => {
  const previousDataDir = process.dataDir;
  let dir = "";
  let problems: StorageProblem[] = [];
  let settings: PersistedState["settings"];

  beforeEach(async () => {
    dir = `${process.dataDir || os.homedir()}/.stoa-large-test-${Math.random().toString(36).slice(2)}`;
    await fs.mkdir(dir, { recursive: true });
    setDataDir(dir);
    settings = snapshotAppStore(createAppStore(false)).settings;
    problems = [];
    onStorageProblem((p) => problems.push(p));
    await loadPersistedState(dir);
  });
  afterEach(async () => {
    await finishPendingDeletes();
    onStorageProblem(null);
    setDataDir(previousDataDir);
    await removeTestDir(dir);
  });

  const save = (sessions: Session[]) =>
    savePersistedState({ sessions, activeSessionId: sessions[0]?.id ?? "", composer: {}, settings }, dir);
  const threads = () => `${dir}/threads`;
  const parts = async (id = "") =>
    (await fs.readdir(threads())).filter((n) => n.endsWith(".part") && n.startsWith(id)).sort();
  const head = (id: string) => fs.readFile(`${threads()}/${id}.jsonl`, "utf8");
  const namedParts = (text: string) => [...text.split("\n")[0].matchAll(/"file":"([^"]+)"/g)].map((m) => m[1]);
  /** What the next launch reads, without deep comparisons of megabytes. */
  const reopened = async (id: string) => (await loadPersistedState(dir))?.sessions.find((s) => s.id === id);
  const expectSame = (actual: ChatMessage[] | undefined, expected: ChatMessage[]) =>
    expect(JSON.stringify(actual) === JSON.stringify(expected)).toBe(true);

  test("a conversation of more than 8 MiB is saved, reopened, continued and stays whole", async () => {
    let messages = long(12);
    await save([thread("t", messages)]);
    expect(problems).toEqual([]);
    expect((await parts()).length > 0).toBe(true);
    expectSame((await reopened("t"))?.messages, messages);
    messages = [...messages, message("new", "and more")];
    await save([thread("t", messages)]);
    expectSame((await reopened("t"))?.messages, messages);
  });

  test("one message of more than 8 MiB is kept, also with characters of several bytes", async () => {
    const messages = [message("a", "before"), message("b", "a中😀".repeat(2 * MB)), message("c", "after")];
    await save([thread("t", messages)]);
    expect(problems).toEqual([]);
    expectSame((await reopened("t"))?.messages, messages);
  });

  test("up to 8 MiB the file is what it always was, and a conversation can go over the limit and back", async () => {
    const messages = long(7);
    const plain = messages.map((m) => JSON.stringify(m)).join("\n");
    await save([thread("t", messages)]);
    expect((await head("t")) === plain).toBe(true);
    await save([thread("t", long(10))]);
    const large = await parts();
    expect(large.length > 0).toBe(true);
    await save([thread("t", messages)]);
    expect((await head("t")) === plain).toBe(true);
    expect(await parts()).toEqual([]);
    // Also when the parts were written before the last launch
    await save([thread("t", long(10))]);
    const store = createAppStore(false);
    hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
    store.sessions.update((all) => all.map((s) => ({ ...s, messages: s.messages.slice(0, 7) })));
    await savePersistedState(snapshotAppStore(store), dir);
    expect((await head("t")) === plain).toBe(true);
    expect(await parts()).toEqual([]);
  });

  test("a growing reply writes only the file with the newest messages", async () => {
    const messages = long(12);
    await save([thread("t", messages)]);
    const before = await parts();
    for (const text of ["He", "Hello", "Hello there"]) {
      await save([thread("t", [...messages, message("r", text, { role: "assistant" })])]);
      expect(await parts()).toEqual(before);
      expect((await head("t")).length < 3 * MB).toBe(true);
    }
    // The first change after a launch leaves them alone too
    const state = await loadPersistedState(dir);
    await save([thread("t", [...state!.sessions[0].messages, message("s", "next")])]);
    expect(await parts()).toEqual(before);
    // Later on, older messages move into a part of their own
    const more = [...messages, ...long(5, 20)];
    await save([thread("t", more)]);
    const after = await parts();
    expect(before.every((name) => after.includes(name))).toBe(true);
    expect(after.length > before.length).toBe(true);
    expectSame((await reopened("t"))?.messages, more);
  });

  test("an earlier message can change, and what comes before it is not written again", async () => {
    const messages = long(20);
    await save([thread("t", messages)]);
    const before = namedParts(await head("t"));
    expect(before.length).toBe(3);
    const edited = messages.map((m) => (m.id === "m9" ? { ...m, content: "edited" } : m));
    await save([thread("t", edited)]);
    const after = namedParts(await head("t"));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(await parts()).toEqual([...after].sort());
    expectSame((await reopened("t"))?.messages, edited);
  });

  test("at every moment of a save the files hold the thread as it was or as it is now", async () => {
    const [first, second] = [long(12), long(14).map((m) => ({ ...m, content: `new ${m.content}` }))];
    let seen = 0;
    for (const [from, to] of [
      [first, second],
      [second, first.slice(0, 3)],
      [first.slice(0, 3), second],
    ]) {
      await save([thread("t", from)]);
      const steps = new Set<string>();
      let isDone = false;
      const saving = save([thread("t", to)]).then(() => void (isDone = true));
      while (!isDone) {
        // An end of the app here leaves this
        const text = await head("t");
        const there = await parts();
        if ((await head("t")) !== text) continue;
        expect(namedParts(text).filter((name) => !there.includes(name))).toEqual([]);
        steps.add(`${text === "" ? "empty" : namedParts(text).join()} | ${there.join()}`);
      }
      await saving;
      seen += steps.size;
      expectSame((await reopened("t"))?.messages, to);
    }
    // More than the ends: also moments at which new parts were there and not yet named
    expect(seen > 3).toBe(true);
  });

  test("a save that ended early leaves the earlier thread, and its parts go at a later launch", async () => {
    const messages = long(12);
    await save([thread("t", messages), thread("small", [message("a", "one")])]);
    const used = await parts();
    // New parts were written, but the thread file does not name them yet
    await fs.writeFile(`${threads()}/t.early-1.part`, `${JSON.stringify(message("x", "half"))}\n`);
    await fs.writeFile(`${threads()}/t.early-2.part.tmp-abc-1`, "cut o");
    await fs.writeFile(`${threads()}/deleted.early-1.part`, "left by a deletion that ended early");
    expectSame((await reopened("t"))?.messages, messages);
    expect((await loadPersistedState(dir))?.sessions.map((s) => s.id)).toEqual(["t", "small"]);
    expect((await cleanupUnusedThreadParts(dir)).removedFiles).toBe(0);
    expect((await cleanupUnusedThreadParts(dir, { graceMs: -1000 })).removedFiles).toBe(3);
    expect(await parts()).toEqual(used);
  });

  test("a thread whose part is missing or cut off is reported and never written over", async () => {
    await save([thread("t", long(12)), thread("u", long(12))]);
    const [lost] = await parts("t.");
    const [cut] = await parts("u.");
    await fs.unlink(`${threads()}/${lost}`);
    await fs.writeFile(`${threads()}/${cut}`, "cut off");
    const heads = [await head("t"), await head("u")];
    const state = await loadPersistedState(dir);
    expect(state?.sessions.map((s) => [s.loadError, s.messagesLoaded])).toEqual([[true, false], [true, false]]);
    expect(problems).toEqual(["read-failed"]);
    await savePersistedState(state!, dir);
    expect((await head("t")) === heads[0] && (await head("u")) === heads[1]).toBe(true);
    expect((await parts()).includes(cut)).toBe(true);
  });

  test("large threads are found by a search and when the index has lost them", async () => {
    const messages = [message("first", "Where it began: 蓝色方案"), ...long(12)];
    await save([thread("t", messages)]);
    const found: string[] = [];
    const listed = [thread("t", [], { messagesLoaded: false })];
    await searchThreadFiles(listed, "蓝色方案", () => false, (_id, m) => found.push(m.messageId), dir);
    // What is written for earlier versions is no message
    await searchThreadFiles(listed, "version of Stoa", () => false, (_id, m) => found.push(m.messageId), dir);
    expect(found).toEqual(["first"]);
    await fs.unlink(`${dir}/index.json`);
    await fs.unlink(`${dir}/index.json.bak`);
    const state = await loadPersistedState(dir);
    expect(state?.sessions.map((s) => [s.id, s.title])).toEqual([["t", "Where it began: 蓝色方案"]]);
    expectSame(await hydrateSessionMessages("t", dir), messages);
  });

  test("pictures in parts stay, and a deleted large thread leaves nothing behind", async () => {
    const [inPart, own] = [picture("A"), picture("B")];
    const messages = [message("p", "look", { images: [inPart] }), ...long(12)];
    const store = createAppStore(false);
    store.sessions.set([
      thread("t", messages),
      thread("own", [message("q", "look", { images: [own] })]),
      thread("t-other", long(9)),
    ]);
    store.activeSessionId.set("own");
    await savePersistedState(snapshotAppStore(store), dir);
    expect((await cleanupOrphanAttachments(dir, { graceMs: -1000 })).removedFiles).toBe(0);
    expect((await reopened("t"))?.messages[0].images).toEqual([inPart]);

    const usage = await inspectStorageUsage(dir, `${dir}/tmp`);
    expect(usage.threadsCount).toBe(3);
    expect(usage.threadsBytes > 21 * MB).toBe(true);

    const undo = deleteSessionsWithUndo(store, ["t"]);
    await savePersistedState(snapshotAppStore(store), dir);
    undo();
    await savePersistedState(snapshotAppStore(store), dir);
    expectSame((await reopened("t"))?.messages, messages);

    const other = await parts("t-other.");
    deleteSessionsWithUndo(store, ["t"]);
    await finishPendingDeletes();
    expect(await parts()).toEqual(other);
    expect((await fs.readdir(`${dir}/attachments`)).length).toBe(1);
  });

  test("a version without parts shows a note, keeps the thread and can add to it", async () => {
    const messages = [message("p", "look", { images: [picture("A")] }), ...long(12)];
    await save([thread("t", messages)]);
    // It reads and writes nothing but this file
    const seen = (await head("t")).split("\n").map((line) => JSON.parse(line) as ChatMessage);
    expect(seen.every((m) => typeof m.id === "string" && typeof m.content === "string")).toBe(true);
    expect(seen[0].role).toBe("assistant");
    expect(seen[0].content).toContain("Update Stoa");
    // It deletes pictures whose names are in none of these files
    expect(attachmentNamesIn(await head("t")).length).toBe(1);
    const added = message("old", "written by the earlier version");
    await fs.writeFile(`${threads()}/t.jsonl`, [...seen, added].map((m) => JSON.stringify(m)).join("\n"));
    // A branch made there names the parts of this thread
    await fs.writeFile(`${threads()}/branch.jsonl`, [...seen, added].map((m) => JSON.stringify(m)).join("\n"));
    expectSame((await reopened("t"))?.messages, [...messages, added]);
    const store = createAppStore(false);
    hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
    store.activeSessionId.set("branch");
    deleteSessionsWithUndo(store, ["t"]);
    await finishPendingDeletes();
    expectSame(await hydrateSessionMessages("branch", dir), [...messages, added]);
  });

  const backups = async () => (await fs.readdir(`${dir}/backups`)).sort();

  test("two backups in the same second are both kept", async () => {
    const [a, b] = await Promise.all([
      saveThreadsBackupFile([thread("a", [message("1", "one")])], dir),
      saveThreadsBackupFile([thread("b", [message("2", "two")])], dir),
    ]);
    expect(a.path === b.path).toBe(false);
    expect((await backups()).length).toBe(2);
    expect((await readThreadsBackup(a.path)).map((s) => s.id)).toEqual(["a"]);
    expect((await readThreadsBackup(b.path)).map((s) => s.id)).toEqual(["b"]);
  });

  test("a history of any size can be backed up and read again from any of its files", async () => {
    const big = { ...picture("A"), dataUrl: `data:image/png;base64,${"A".repeat(9 * MB)}` };
    const sessions = [
      thread("t", [message("p", "看", { images: [big] }), ...long(12)], { pinned: true }),
      thread("u", [message("x", "small\nlines")]),
    ];
    await save(sessions);
    for (const s of sessions) forgetSavedThread(s.id);
    const unloaded = sessions.map((s) => ({ ...s, messages: [], messagesLoaded: false }));
    const backup = await saveThreadsBackupFile(unloaded, dir);
    expect([backup.count, backup.unreadable]).toEqual([2, []]);
    const files = (await fs.readdir(backup.path)).sort();
    expect(files.length > 3).toBe(true);
    for (const path of [backup.path, `${backup.path}/${files[1]}`, `${backup.path}/backup.json`]) {
      const back = await readThreadsBackup(path);
      expect(back.map((s) => [s.id, s.title, s.pinned])).toEqual([["t", "Title of t", true], ["u", "Title of u", undefined]]);
      for (const [i, s] of back.entries()) expectSame(s.messages, sessions[i].messages);
    }
    // Without one of its files it is refused as a whole
    await fs.unlink(`${backup.path}/${files[2]}`);
    const refused = await readThreadsBackup(backup.path).catch((err: unknown) => err);
    expect(refused instanceof IncompleteBackupError).toBe(true);
  });

  test("a backup says which threads it lacks", async () => {
    await save([thread("ok", [message("a", "one")]), thread("bad", long(12)), thread("gone", [message("b", "two")])]);
    await fs.unlink(`${threads()}/${(await parts())[0]}`);
    await fs.unlink(`${threads()}/gone.jsonl`);
    const listed = ["ok", "bad", "gone"].map((id) => thread(id, [], { messagesLoaded: false }));
    const backup = await saveThreadsBackupFile(listed, dir);
    expect([backup.count, backup.unreadable]).toEqual([1, ["Title of bad", "Title of gone"]]);
    expect((await readThreadsBackup(backup.path)).map((s) => s.messages[0].content)).toEqual(["one"]);
  });

  test("a backup that ended early is not taken for one, and the next backup removes it", async () => {
    const half = `${dir}/backups/stoa-threads-2026-01-01-000000.incomplete`;
    await fs.mkdir(half, { recursive: true });
    await fs.writeFile(`${half}/0001.part`, '{"app":"Stoa","sessions":[');
    const refused = await readThreadsBackup(`${half}/0001.part`).catch((err: unknown) => err);
    expect(refused instanceof IncompleteBackupError).toBe(true);
    const { path } = await saveThreadsBackupFile([thread("a", [])], dir);
    expect(await backups()).toEqual([path.slice(path.lastIndexOf("/") + 1)]);
  });

  test("backups of earlier versions are still read", async () => {
    const session = { id: "t", title: "Old", updatedAt: 5, messages: [message("a", "one")] };
    const old = `${dir}/stoa-threads-2026-01-01.json`;
    const surround = { app: "Stoa", formatVersion: 1, exportedAt: "2026-01-01T00:00:00.000Z", threadCount: 1 };
    for (const text of [JSON.stringify({ ...surround, sessions: [session] }, null, 2), JSON.stringify([session])]) {
      await fs.writeFile(old, text);
      const back = await readThreadsBackup(old);
      expect(back).toEqual([{ ...session, messagesLoaded: true }]);
    }
    // One in a file that was made of a large thread by a version without parts
    const note = { ...message("n", "too long"), storedParts: [{ file: "t.a-1.part", chars: 3, lines: 1 }] };
    await fs.writeFile(old, JSON.stringify({ ...surround, sessions: [{ ...session, messages: [note] }] }));
    await save(await readThreadsBackup(old));
    expect((await reopened("t"))?.messages).toEqual([message("n", "too long")]);
  });
});
