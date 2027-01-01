import * as fs from "fs/promises";
import { afterEach, beforeEach, describe, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { deleteSessionsWithUndo, finishPendingDeletes } from "./controllers/session-actions";
import { bytesToBase64, encodeBase64 } from "./images";
import {
  hydrateSessionMessages,
  loadPersistedState,
  onStorageProblem,
  onThreadDeleted,
  onThreadsRestored,
  savePersistedState,
  type PersistedState,
  type StorageProblem,
} from "./storage";
import { createAppStore, hydrateAppStore, snapshotAppStore } from "./store/useAppStore";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ChatMessage, ImageAttachment, Session } from "./types";

const picture = (fill: string, id = "img-1"): ImageAttachment => ({
  id,
  name: "p.png",
  mimeType: "image/png",
  dataUrl: `data:image/png;base64,${fill.repeat(9000)}`,
});
const message = (id: string, content: string, images?: ImageAttachment[]): ChatMessage => ({
  id,
  role: "user",
  content,
  ...(images ? { images } : {}),
});
const thread = (id: string, messages: ChatMessage[], more: Partial<Session> = {}): Session => ({
  id,
  title: `Title of ${id}`,
  updatedAt: 1000,
  messages,
  messagesLoaded: true,
  ...more,
});

describe("Checkpoints write what changed and nothing else", () => {
  const previousDataDir = process.dataDir;
  let dir = "";
  let problems: StorageProblem[] = [];
  let settings: PersistedState["settings"];

  beforeEach(async () => {
    dir = `${process.dataDir || os.homedir()}/.stoa-checkpoint-test-${Math.random().toString(36).slice(2)}`;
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
    onThreadDeleted(null);
    setDataDir(previousDataDir);
    await removeTestDir(dir);
  });

  const save = (sessions: Session[], more: Partial<PersistedState> = {}) =>
    savePersistedState({ sessions, activeSessionId: sessions[0]?.id ?? "", composer: {}, settings, ...more }, dir);
  const threadFile = (id: string) => `${dir}/threads/${id}.jsonl`;
  const onDisk = async (id: string) => await hydrateSessionMessages(id, dir);
  const backup = () => fs.readFile(`${dir}/index.json.bak`, "utf8");
  const reopen = async () => {
    const store = createAppStore(false);
    hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
    return store;
  };

  test("an edit after a checkpoint is saved, and so is taking it back", async () => {
    const first = [message("a", "one"), message("b", "two")];
    await save([thread("t", first)]);
    const edited = [first[0], { ...first[1], content: "two, edited" }];
    await save([thread("t", edited)]);
    expect(await onDisk("t")).toEqual(edited);
    await save([thread("t", first)]);
    expect(await onDisk("t")).toEqual(first);
    await save([thread("t", first.slice(0, 1))]);
    expect(await onDisk("t")).toEqual(first.slice(0, 1));
  });

  test("a changed picture is saved, and one on disk keeps the name of its file", async () => {
    await save([thread("t", [message("a", "look", [picture("A")])])]);
    const names = await fs.readdir(`${dir}/attachments`);
    expect(names).toEqual(["img-1-drbm88-9m0nqn.b64"]);
    const store = await reopen();
    const loaded = store.sessions()[0].messages[0];
    await save([thread("t", [{ ...loaded, content: "look again" }])]);
    expect(await fs.readdir(`${dir}/attachments`)).toEqual(names);
    const changed = [message("a", "look again", [{ ...loaded.images![0], dataUrl: picture("B").dataUrl }])];
    await save([thread("t", changed)]);
    expect(await onDisk("t")).toEqual(changed);
  });

  test("a picture whose file has gone is written again with the next change", async () => {
    const look = message("a", "look", [picture("A")]);
    await save([thread("t", [look])]);
    for (const name of await fs.readdir(`${dir}/attachments`)) await fs.unlink(`${dir}/attachments/${name}`);
    await save([thread("t", [look, message("b", "more")])]);
    expect((await onDisk("t"))[0]).toEqual(look);
  });

  // More than the runtime writes at once
  const large = (fill: string, id = "img-big"): ImageAttachment => ({
    ...picture(fill, id),
    dataUrl: `data:image/png;base64,${fill.repeat(9 * 1024 * 1024)}`,
  });

  test("a very large picture is kept, in a message and in the composer", async () => {
    const sent = [message("a", "look", [large("A")])];
    const waiting = [large("B", "img-1"), picture("C", "img-2")];
    await save([thread("t", sent)], { composer: { t: { draft: "", docs: [], images: waiting } } });
    expect(problems).toEqual([]);
    const state = await loadPersistedState(dir);
    expect(state?.sessions[0].messages).toEqual(sent);
    expect(state?.composer.t.images).toEqual(waiting);
    expect(state?.lostAttachments).toEqual({});
  });

  test("attachments that are too large say so and keep no other conversation from being saved", async () => {
    const problemsWithTitles: Array<[StorageProblem, string?]> = [];
    onStorageProblem((...problem) => problemsWithTitles.push(problem));
    const huge = {
      id: "d",
      name: "huge.txt",
      text: "x".repeat(65 * 1024 * 1024),
      chars: 65 * 1024 * 1024,
      path: "/huge.txt",
    };
    await save([thread("huge", []), thread("after", [message("b", "two")])], {
      composer: { huge: { draft: "", docs: [huge], images: [] } },
    });
    expect(problemsWithTitles).toEqual([["thread-too-large", "Title of huge"]]);
    expect(await onDisk("after")).toEqual([message("b", "two")]);
    const index = await fs.readFile(`${dir}/index.json`, "utf8");
    expect(index).toContain("Title of huge");
  });

  const pictures = async () => (await fs.readdir(`${dir}/attachments`)).length;

  test("deleting a conversation deletes its pictures, except those another one shows", async () => {
    const store = createAppStore(false);
    const shared = message("a", "look", [picture("A", "shared")]);
    store.sessions.set([
      thread("gone", [shared, message("b", "and", [large("B", "own")])]),
      thread("fork", [shared]),
      thread("draft", []),
    ]);
    store.activeSessionId.set("draft");
    store.pendingImages.set([picture("C", "waiting")]);
    await savePersistedState(snapshotAppStore(store), dir);
    expect(await pictures()).toBe(4);
    deleteSessionsWithUndo(store, ["gone"]);
    await finishPendingDeletes();
    expect(await pictures()).toBe(2);
    expect(await onDisk("fork")).toEqual([shared]);
    expect((await loadPersistedState(dir))?.composer.draft.images).toEqual([picture("C", "waiting")]);
  });

  test("a picture taken out of the composer is deleted, one that was sent stays", async () => {
    const [sent, dropped] = [picture("A", "sent"), picture("B", "dropped")];
    await save([thread("t", [])], { composer: { t: { draft: "", docs: [], images: [sent, dropped] } } });
    expect(await pictures()).toBe(2);
    await save([thread("t", [message("a", "look", [sent])])]);
    expect(await pictures()).toBe(1);
    expect((await onDisk("t"))[0].images).toEqual([sent]);
  });

  test("the first save after launch leaves threads alone that did not change", async () => {
    await save([thread("same", [message("a", "one")]), thread("edited", [message("b", "two")])]);
    const store = await reopen();
    await fs.writeFile(threadFile("same"), "as it was");
    store.sessions.update((list) =>
      list.map((s) => (s.id === "edited" ? { ...s, messages: [...s.messages, message("c", "three")] } : s)),
    );
    await savePersistedState(snapshotAppStore(store), dir);
    expect(await fs.readFile(threadFile("same"), "utf8")).toBe("as it was");
    expect((await onDisk("edited")).map((m) => m.content)).toEqual(["two", "three"]);
  });

  test("the first save after launch writes what loading repaired", async () => {
    const line = (m: ChatMessage) => JSON.stringify(m);
    await save([thread("broken", [message("a", "one")]), thread("inline", [message("b", "two")])]);
    await fs.writeFile(threadFile("broken"), `${line(message("a", "one"))}\n{ half a li`);
    await fs.writeFile(threadFile("inline"), line(message("b", "two", [picture("A")])));
    const store = await reopen();
    await savePersistedState(snapshotAppStore(store), dir);
    expect(await fs.readFile(threadFile("broken"), "utf8")).toBe(line(message("a", "one")));
    expect(await fs.readFile(threadFile("inline"), "utf8")).toContain("attachment://");
  });

  test("whatever happens between checkpoints, a restart shows the same threads", async () => {
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    let sessions = ["x", "y", "z"].map((id) => thread(id, [message(`${id}0`, "start")]));
    let removed: Session | null = null;
    const change = (fn: (messages: ChatMessage[]) => ChatMessage[]) => {
      const at = pick(sessions.length);
      sessions = sessions.map((s, i) => (i === at ? { ...s, messages: fn(s.messages) } : s));
    };
    for (let step = 0; step < 200; step++) {
      const at = pick(4);
      const kind = pick(9);
      if (kind <= 1) change((all) => [...all, message(`m${step}`, `new ${step}`)]);
      if (kind === 2) change((all) => all.map((m, i) => (i === at ? { ...m, content: `edit ${step}` } : m)));
      if (kind === 3) change((all) => all.slice(0, Math.max(1, all.length - at)));
      if (kind === 4) change((all) => all.map((m, i) => (i === at ? { ...m, images: [picture("ABCD"[at])] } : m)));
      if (kind === 5 && !removed) [removed, ...sessions] = sessions;
      if (kind === 6 && removed) {
        sessions = [...sessions, removed];
        removed = null;
      }
      if (kind >= 7) await save(sessions);
      if (kind === 8) {
        const state = await loadPersistedState(dir);
        const back = sessions.map((s) => state?.sessions.find((o) => o.id === s.id));
        expect(back.map((s) => s?.messages.length)).toEqual(sessions.map((s) => s.messages.length));
        // A thread without its entry in the index is only listed, its messages are read when it is opened
        expect(back.map((s) => s?.messages)).toEqual(sessions.map((s) => s.messages));
        sessions = back.flatMap((s) => (s ? [s] : []));
      }
    }
  });

  test("a thread whose deletion is undone after a checkpoint is saved whole", async () => {
    const store = createAppStore(false);
    store.sessions.set([thread("kept", [message("a", "one")]), thread("undone", [message("b", "two")])]);
    store.activeSessionId.set("kept");
    await savePersistedState(snapshotAppStore(store), dir);
    const undo = deleteSessionsWithUndo(store, ["undone"]);
    await savePersistedState(snapshotAppStore(store), dir);
    // The app saves when it is told so, or the next launch would still delete the thread
    let saved: Promise<void> | null = null;
    onThreadsRestored(() => void (saved = savePersistedState(snapshotAppStore(store), dir)));
    undo();
    onThreadsRestored(null);
    expect(saved === null).toBe(false);
    await saved;
    const back = await reopen();
    expect(back.sessions().map((s) => [s.id, s.title, s.messages[0].content])).toEqual([
      ["kept", "Title of kept", "one"],
      ["undone", "Title of undone", "two"],
    ]);
  });

  test("a deleted thread does not come back when the app ends before its files are gone", async () => {
    const store = createAppStore(false);
    store.sessions.set([thread("kept", [message("a", "one")]), thread("gone", [message("b", "two")])]);
    store.activeSessionId.set("kept");
    await savePersistedState(snapshotAppStore(store), dir);
    deleteSessionsWithUndo(store, ["gone"]);
    await savePersistedState(snapshotAppStore(store), dir);
    expect(await fs.exists(threadFile("gone"))).toBe(true);
    expect((await reopen()).sessions().map((s) => s.id)).toEqual(["kept"]);
    for (let i = 0; i < 100 && (await fs.exists(threadFile("gone"))); i++) await new Promise((r) => setTimeout(r, 10));
    expect(await fs.exists(threadFile("gone"))).toBe(false);
  });

  const remembered = { id: "m1", content: "Prefers Bun", enabled: true, createdAt: 1 };

  test("a damaged or missing index comes back from its backup, with everything only it knows", async () => {
    settings = { ...settings, memories: [remembered], temperature: 0.3 };
    await save([
      thread("p", [message("a", "one")], { pinned: true, workspaceDir: "/work/p" }),
      thread("q", [message("b", "two")]),
    ]);
    for (const damage of ["", "{ broken", null]) {
      if (damage === null) await fs.unlink(`${dir}/index.json`);
      else await fs.writeFile(`${dir}/index.json`, damage);
      problems = [];
      const store = await reopen();
      expect(problems).toEqual(["index-restored"]);
      expect(store.sessions().map((s) => [s.title, s.pinned, s.workspaceDir, s.messages[0].content])).toEqual([
        ["Title of p", true, "/work/p", "one"],
        ["Title of q", undefined, undefined, "two"],
      ]);
      expect([store.memories(), store.temperature()]).toEqual([[remembered], 0.3]);
      expect(await backup()).toContain("Prefers Bun");
      await savePersistedState(snapshotAppStore(store), dir);
    }
  });

  test("the backup holds no text of a conversation and no draft", async () => {
    await save([thread("t", [message("a", "my secret")])], {
      composer: { t: { draft: "sk-not-sent", docs: [], images: [] } },
    });
    expect(await fs.readFile(`${dir}/drafts.json`, "utf8")).toContain("sk-not-sent");
    expect(await backup()).not.toContain("sk-not-sent");
    expect(await backup()).not.toContain("my secret");
  });

  test("what is deleted leaves the backup with the next save and cannot come back from an older one", async () => {
    settings = { ...settings, memories: [remembered] };
    const both = [thread("kept", [message("a", "one")]), thread("gone", [message("b", "two")])];
    const store = createAppStore(false);
    hydrateAppStore(store, { sessions: both, activeSessionId: "kept", composer: {}, settings }, () => undefined);
    await savePersistedState(snapshotAppStore(store), dir);
    const older = await backup();
    const deleted: string[] = [];
    onThreadDeleted((id) => deleted.push(id));
    deleteSessionsWithUndo(store, ["gone"]);
    store.memories.set([]);
    await savePersistedState(snapshotAppStore(store), dir);
    expect(deleted).toEqual([]);
    expect(await backup()).not.toContain("Title of gone");
    expect(await backup()).not.toContain("Prefers Bun");
    await finishPendingDeletes();
    expect(deleted).toEqual(["gone"]);

    await fs.writeFile(`${dir}/index.json.bak`, older);
    await fs.writeFile(`${dir}/index.json`, "{ broken");
    expect((await reopen()).sessions().map((s) => s.id)).toEqual(["kept"]);
  });

  test("an index saved by an earlier version gets a backup at launch", async () => {
    await save([thread("t", [message("a", "one")])]);
    const before = await backup();
    await fs.unlink(`${dir}/index.json.bak`);
    await loadPersistedState(dir);
    expect(await backup()).toBe(before);
  });
});

test("base64 is the same with and without the runtime's own encoder", () => {
  for (const length of [0, 1, 2, 3, 4, 255, 1000]) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 37) & 255);
    expect(bytesToBase64(bytes)).toBe(encodeBase64(bytes));
  }
  expect(encodeBase64(Uint8Array.from([72, 105, 33, 255]))).toBe("SGkh/w==");
});
