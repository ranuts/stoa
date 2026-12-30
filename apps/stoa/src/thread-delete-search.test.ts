import * as fs from "fs/promises";
import { afterEach, beforeEach, describe, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { deleteSessionsWithUndo, finishPendingDeletes, keepDeletedSession } from "./controllers/session-actions";
import { compactSession } from "./harness/rag";
import { loadPersistedState, savePersistedState, searchThreadFiles } from "./storage";
import { createAppStore, snapshotAppStore } from "./store/useAppStore";
import { removeTestDir } from "./test-fs";
import type { ChatMessage, Session } from "./types";

const message = (id: string, content: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "user",
  content,
  ...over,
});
let run = 0;
const thread = (n: number, content = `hello ${n}`): Session => ({
  id: `ds${run}-${n}`,
  title: `Thread ${n}`,
  updatedAt: 1000 - n,
  messages: [message(`m${n}`, content)],
  messagesLoaded: true,
});
const storeWith = (sessions: Session[]) => {
  const store = createAppStore(false);
  store.sessions.set(sessions);
  store.activeSessionId.set(sessions[0].id);
  return store;
};

describe("Deleting and finding threads", () => {
  let dir = "";
  beforeEach(async () => {
    run += 1;
    dir = `${process.dataDir || os.homedir()}/.stoa-delete-test-${Math.random().toString(36).slice(2)}`;
    await fs.mkdir(dir, { recursive: true });
  });
  afterEach(async () => {
    await finishPendingDeletes();
    await removeTestDir(dir);
  });

  test("undo puts deleted threads back where they were, with their messages", () => {
    const list = [0, 1, 2, 3].map((n) => thread(n));
    const store = storeWith(list);
    const undo = deleteSessionsWithUndo(store, [list[0].id, list[2].id]);
    expect(store.sessions().map((s) => s.id)).toEqual([list[1].id, list[3].id]);
    undo();
    expect(store.sessions().map((s) => s.id)).toEqual(list.map((s) => s.id));
    expect(store.sessions()[2].messages[0].content).toBe("hello 2");
    expect(store.activeSessionId()).toBe(list[0].id);
  });

  test("undoing the deletion of every thread drops the empty one that stood in", () => {
    const only = thread(0);
    const store = storeWith([only]);
    const undo = deleteSessionsWithUndo(store, [only.id]);
    expect(store.sessions().length).toBe(1);
    expect(store.activeSessionId()).not.toBe(only.id);
    undo();
    expect(store.sessions().map((s) => s.id)).toEqual([only.id]);
  });

  test("a message for a thread that is being deleted brings it back with its history", async () => {
    const list = [0, 1].map((n) => thread(n));
    const store = storeWith(list);
    deleteSessionsWithUndo(store, [list[0].id]);
    keepDeletedSession(list[0].id);
    expect(store.sessions().map((s) => s.id)).toEqual(list.map((s) => s.id));
    await savePersistedState(snapshotAppStore(store), dir);
    await finishPendingDeletes();
    const saved = (await loadPersistedState(dir))!.sessions.find((s) => s.id === list[0].id);
    expect(saved?.messages.map((m) => m.content)).toEqual(["hello 0"]);
  });

  test("a thread deleted twice comes back as it was last", () => {
    const store = createAppStore(false);
    const list = [thread(1), thread(2)];
    store.sessions.set(list);
    deleteSessionsWithUndo(store, [list[0].id]);
    keepDeletedSession(list[0].id);
    store.sessions.update((all) => all.map((s) => (s.id === list[0].id ? { ...s, title: "later" } : s)));
    deleteSessionsWithUndo(store, [list[0].id]);
    keepDeletedSession(list[0].id);
    expect(store.sessions().find((s) => s.id === list[0].id)?.title).toBe("later");
  });

  test("deleting again keeps the earlier deletion undoable", () => {
    const list = [0, 1, 2].map((n) => thread(n));
    const store = storeWith(list);
    const undoFirst = deleteSessionsWithUndo(store, [list[0].id]);
    const undoSecond = deleteSessionsWithUndo(store, [list[1].id]);
    undoSecond();
    expect(store.sessions().map((s) => s.id)).toEqual([list[1].id, list[2].id]);
    undoFirst();
    expect(store.sessions().map((s) => s.id)).toEqual(list.map((s) => s.id));
  });

  test("text in the middle of an old thread is found although the thread is not loaded", async () => {
    const list = Array.from({ length: 16 }, (_, n) => thread(n));
    list[15] = {
      ...list[15],
      messages: Array.from({ length: 30 }, (_, i) =>
        message(`x${i}`, i === 3 ? `${"开头 ".repeat(200)}他说 "蓝色方案" 更好` : `line ${i}`),
      ),
    };
    await savePersistedState(snapshotAppStore(storeWith(list)), dir);
    const state = await loadPersistedState(dir);
    const last = state!.sessions.find((s) => s.id === list[15].id)!;
    expect(last.messagesLoaded).toBe(false);
    const found: Array<[string, string, string]> = [];
    await searchThreadFiles(state!.sessions, '"蓝色方案"', () => false, (id, m) => found.push([id, m.excerpt, m.messageId]), dir);
    expect(found.length).toBe(1);
    expect(found[0][0]).toBe(list[15].id);
    expect(found[0][1]).toContain("蓝色方案");
    expect(found[0][2]).toBe("x3");
  });

  test("messages added after the first save are on disk, and so are their images", async () => {
    const image = "data:image/png;base64,iVBORw0KGgo=";
    const store = storeWith([thread(0)]);
    await savePersistedState(snapshotAppStore(store), dir);
    store.sessions.update((all) =>
      all.map((s) => ({
        ...s,
        messages: [
          ...s.messages,
          message("a1", "second", { images: [{ id: "i1", name: "p.png", mimeType: "image/png", dataUrl: image }] }),
          message("a2", "third"),
        ],
      })),
    );
    await savePersistedState(snapshotAppStore(store), dir);
    const back = (await loadPersistedState(dir))!.sessions[0].messages;
    expect(back.map((m) => m.content)).toEqual(["hello 0", "second", "third"]);
    expect(back[1].images?.[0].dataUrl).toBe(image);
  });
  test("a thread that was compacted stays so after a restart, with every message", async () => {
    const long = { ...thread(0), messages: Array.from({ length: 9 }, (_, i) => message(`c${i}`, `line ${i}`)) };
    const compacted = compactSession(long);
    expect(compacted.compactedThroughId).not.toBe(undefined);
    await savePersistedState(snapshotAppStore(storeWith([compacted])), dir);
    const back = (await loadPersistedState(dir))!.sessions[0];
    expect(back.compactedThroughId).toBe(compacted.compactedThroughId);
    expect(back.messages.map((m) => m.content)).toEqual(long.messages.map((m) => m.content));
  });
});
