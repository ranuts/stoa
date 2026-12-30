import * as fs from "fs/promises";
import { afterEach, beforeEach, describe, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { cliOnlyLooks, cliOwnModes } from "./cli-backend";
import type { TaskRecord } from "./schedule";
import { deleteSessionsWithUndo, finishPendingDeletes } from "./controllers/session-actions";
import {
  hydrateSessionMessages,
  loadPersistedState,
  onStorageProblem,
  savePersistedState,
  type StorageProblem,
} from "./storage";
import {
  createAppStore,
  hydrateAppStore,
  mirrorRemoteSessions,
  openOrCreateEmptyThread,
  releaseIdleThreads,
  restoreLocalSessions,
  snapshotAppStore,
} from "./store/useAppStore";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ChatMessage, Session } from "./types";

const message = (id: string, content: string): ChatMessage => ({ id, role: "user", content });
// The save cache is keyed by thread id, so every test needs ids of its own
let run = 0;
const tid = (n: number) => `t${run}-${n}`;
const thread = (n: number): Session => ({
  id: tid(n),
  title: `Thread ${n}`,
  updatedAt: 1000 - n,
  messages: [message(`m${n}`, `hello ${n}`)],
  messagesLoaded: true,
});

describe("Thread persistence never loses data", () => {
  let dir = "";
  let problems: StorageProblem[] = [];

  beforeEach(async () => {
    dir = `${process.dataDir || os.homedir()}/.stoa-persist-test-${Math.random().toString(36).slice(2)}`;
    problems = [];
    run += 1;
    onStorageProblem((p) => problems.push(p));
    await fs.mkdir(dir, { recursive: true });
  });
  afterEach(async () => {
    onStorageProblem(null);
    await removeTestDir(dir);
  });

  async function saveThreads(count: number) {
    const store = createAppStore(false);
    const sessions = Array.from({ length: count }, (_, i) => thread(i));
    store.sessions.set(sessions);
    store.activeSessionId.set(tid(0));
    await savePersistedState(snapshotAppStore(store), dir);
  }

  test("30 threads survive restart, hydration and another save", async () => {
    await saveThreads(30);
    const store = createAppStore(false);
    const state = await loadPersistedState(dir);
    expect(state?.sessions.some((s) => s.messagesLoaded === false)).toBe(true);
    hydrateAppStore(store, state, () => undefined);
    expect(store.sessions().length).toBe(30);
    await savePersistedState(snapshotAppStore(store), dir);
    expect((await hydrateSessionMessages(tid(29), dir))[0].content).toBe("hello 29");
  });

  test("a saved Gemini CLI choice moves to Antigravity CLI, and a picked CLI mode is kept", async () => {
    const store = createAppStore(false);
    store.routeTarget.set("cloud");
    store.cloudConfig.set({ baseUrl: "cli://gemini", apiKey: "", model: "gemini-2.5-pro" });
    store.providerFailoverOrder.set(["gemini-cli", "claude-cli", "agy-cli"]);
    store.cloudProviderUrls.set({ "gemini-cli": "cli://gemini" });
    store.permissionMode.set("readonly");
    store.pickCliMode("claude", "acceptEdits");
    await savePersistedState(snapshotAppStore(store), dir);
    const reopened = createAppStore(false);
    hydrateAppStore(reopened, await loadPersistedState(dir), () => undefined);
    expect(reopened.cloudConfig()).toEqual({ baseUrl: "cli://agy", apiKey: "", model: "gemini-4-neon-high" });
    expect(reopened.providerFailoverOrder()).toEqual(["agy-cli", "claude-cli"]);
    expect(reopened.cloudProviderUrls()).toEqual({ "agy-cli": "cli://agy" });
    expect([reopened.cliModes(), reopened.permissionMode()]).toEqual([{ claude: "acceptEdits" }, "readonly"]);
  });

  test("a limit an older version put on CLIs stays, and following their own setting does too", async () => {
    const openedFrom = async (old: Record<string, unknown>) => {
      await savePersistedState(snapshotAppStore(createAppStore(false)), dir);
      const file = `${dir}/index.json`;
      const index = JSON.parse(await fs.readFile(file, "utf8")) as { settings: Record<string, unknown> };
      await fs.writeFile(file, JSON.stringify({ ...index, settings: { ...index.settings, cliModes: undefined, ...old } }));
      const store = createAppStore(false);
      hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
      return store.cliModes().claude;
    };
    expect(await openedFrom({ permissionMode: "readonly" })).toBe("plan");
    expect(await openedFrom({ permissionMode: "ask", cliFollowsOwn: false })).toBe("default");
    expect(await openedFrom({ permissionMode: "ask" })).toBe(undefined);
    expect(await openedFrom({ permissionMode: "auto" })).toBe(undefined);
  });

  test("what is typed before the saved threads are read is still there afterwards", async () => {
    await saveThreads(2);
    const store = createAppStore(false);
    store.draft.set("typed early");
    hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
    expect(store.activeSessionId()).toBe(tid(0));
    expect(store.draft()).toBe("typed early");
  });

  const doc = { id: "d1", name: "plan.md", text: "the whole plan", chars: 14, path: "/gone/plan.md" };
  const image = { id: "i1", name: "p.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
  const reopen = async () => {
    const store = createAppStore(false);
    hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
    return store;
  };

  test("drafts, documents and images wait in their own threads across restarts", async () => {
    const store = createAppStore(false);
    const blank = { ...thread(2), messages: [] };
    store.sessions.set([{ ...thread(0), messages: [] }, thread(1), blank]);
    store.activeSessionId.set(tid(1));
    store.draft.set("unsent");
    store.attachedDocs.set([doc]);
    store.pendingImages.set([image]);
    store.draft.set("in a blank thread", tid(2));
    await savePersistedState(snapshotAppStore(store), dir);

    const second = await reopen();
    expect(second.draft()).toBe("unsent");
    expect(second.attachedDocs()).toEqual([doc]);
    expect(second.pendingImages()).toEqual([image]);
    expect(second.draft.of(tid(2))).toBe("in a blank thread");
    expect(second.sessions().some((s) => s.id === tid(2))).toBe(true);

    second.draft.set("");
    second.attachedDocs.set([]);
    second.pendingImages.set([]);
    await savePersistedState(snapshotAppStore(second), dir);
    const third = await reopen();
    expect([third.draft(), third.attachedDocs().length, third.pendingImages().length]).toEqual(["", 0, 0]);
    expect(await fs.readdir(`${dir}/composer`)).toEqual([]);
  });

  test("typing writes the drafts alone, and drafts of an earlier version are taken over", async () => {
    await saveThreads(2);
    const index = () => fs.readFile(`${dir}/index.json`, "utf8");
    const store = createAppStore(false);
    hydrateAppStore(store, await loadPersistedState(dir), () => undefined);
    store.draft.set("typed");
    await savePersistedState(snapshotAppStore(store), dir);
    expect(await index()).not.toContain("typed");
    expect(JSON.parse(await fs.readFile(`${dir}/drafts.json`, "utf8"))).toEqual({ [tid(0)]: "typed" });

    const old = JSON.parse(await index()) as { threads: Array<{ id: string; draft?: string }> };
    old.threads = old.threads.map((t) => ({ ...t, draft: `old ${t.id}` }));
    await fs.writeFile(`${dir}/index.json`, JSON.stringify(old));
    expect((await loadPersistedState(dir))?.composer[tid(0)]?.draft).toBe("typed");
    await fs.unlink(`${dir}/drafts.json`);
    expect((await loadPersistedState(dir))?.composer[tid(0)]?.draft).toBe(`old ${tid(0)}`);
  });

  test("only saved threads that nobody uses leave the memory, and they come back whole", async () => {
    const store = createAppStore(false);
    store.sessions.set(Array.from({ length: 20 }, (_, i) => thread(i)));
    store.activeSessionId.set(tid(19));
    await savePersistedState(snapshotAppStore(store), dir);
    const changed = [...thread(17).messages, message("new", "not saved yet")];
    store.sessions.update((l) => l.map((s) => (s.id === tid(17) ? { ...s, messages: changed } : s)));
    const task = { id: "job", title: "Job", prompt: "p", intervalMins: 60, enabled: true, threadId: tid(15) };
    store.scheduledTasks.set([task as unknown as TaskRecord]);
    releaseIdleThreads(store, [tid(19), tid(18)], [tid(16)]);
    const released = store.sessions().filter((s) => s.messagesLoaded === false);
    // 19 is open, 18 was open lately, 16 waits, 15 belongs to a task, 17 has something new, and 0 to 10 are the newest others
    expect(released.map((s) => s.id)).toEqual([11, 12, 13, 14].map(tid));
    expect(released.every((s) => s.messages.length === 0)).toBe(true);
    await savePersistedState(snapshotAppStore(store), dir);
    expect((await hydrateSessionMessages(tid(14), dir))[0].content).toBe("hello 14");
    expect((await hydrateSessionMessages(tid(17), dir)).length).toBe(2);
  });

  test("read-only that a phone set is still the phone's after a restart", async () => {
    const store = createAppStore(false);
    store.permissionMode.set("readonly");
    store.isReadonlyFromPhone.set(true);
    await savePersistedState(snapshotAppStore(store), dir);
    const next = createAppStore(false);
    hydrateAppStore(next, await loadPersistedState(dir), () => undefined);
    expect([next.permissionMode(), next.isReadonlyFromPhone()]).toEqual(["readonly", true]);
  });

  test("what a CLI said of its own mode is known after a restart, until it says something else", async () => {
    cliOwnModes.set({ codex: "read-only", claude: "plan" });
    await savePersistedState(snapshotAppStore(createAppStore(false)), dir);
    cliOwnModes.set({ claude: "auto" });
    hydrateAppStore(createAppStore(false), await loadPersistedState(dir), () => undefined);
    expect([cliOnlyLooks("codex", undefined), cliOnlyLooks("claude", undefined)]).toEqual([true, false]);
    cliOwnModes.set({});
  });

  test("text typed before a saved draft is read goes after it", async () => {
    const store = createAppStore(false);
    store.sessions.set([thread(0)]);
    store.activeSessionId.set(tid(0));
    store.draft.set("saved");
    await savePersistedState(snapshotAppStore(store), dir);
    const next = createAppStore(false);
    next.draft.set("typed early");
    hydrateAppStore(next, await loadPersistedState(dir), () => undefined);
    expect(next.draft()).toBe("saved\ntyped early");
  });

  test("a document that cannot be read back is named as no longer attached", async () => {
    const store = createAppStore(false);
    store.sessions.set([thread(0)]);
    store.activeSessionId.set(tid(0));
    store.attachedDocs.set([doc]);
    await savePersistedState(snapshotAppStore(store), dir);
    await fs.writeFile(`${dir}/composer/${tid(0)}.json`, "{ broken");
    const next = await reopen();
    expect(next.attachedDocs()).toEqual([]);
    expect(next.notice()).toContain("plan.md");
  });

  test("deleting a thread deletes what was attached in it", async () => {
    const previous = process.dataDir;
    setDataDir(dir);
    try {
      const store = createAppStore(false);
      store.sessions.set([thread(0), thread(1)]);
      store.attachedDocs.set([doc], tid(0));
      store.attachedDocs.set([doc], tid(1));
      await savePersistedState(snapshotAppStore(store), dir);
      deleteSessionsWithUndo(store, [tid(0)]);
      await finishPendingDeletes();
      await savePersistedState(snapshotAppStore(store), dir);
      expect(await fs.readdir(`${dir}/composer`)).toEqual([`${tid(1)}.json`]);
    } finally {
      setDataDir(previous);
    }
  });

  test("New thread never reopens an old one that is not loaded yet", () => {
    const store = createAppStore(false);
    store.sessions.set([{ ...thread(1), messages: [], messagesLoaded: false }]);
    store.activeSessionId.set(tid(1));
    openOrCreateEmptyThread(store);
    expect(store.activeSessionId()).not.toBe(tid(1));
    expect(store.sessions().length).toBe(2);
  });

  test("settings of a later version survive a save by this one", async () => {
    await saveThreads(1);
    const index = JSON.parse(await fs.readFile(`${dir}/index.json`, "utf8"));
    await fs.writeFile(`${dir}/index.json`, JSON.stringify({ ...index, settings: { ...index.settings, later: 7 } }));
    const state = await loadPersistedState(dir);
    if (!state) throw new Error("nothing loaded");
    await savePersistedState({ ...state, activeSessionId: "" }, dir);
    const saved = JSON.parse(await fs.readFile(`${dir}/index.json`, "utf8"));
    expect(saved.activeSessionId).toBe("");
    expect(saved.settings.later).toBe(7);
  });

  test("what a newer format holds is shown but never written over", async () => {
    await saveThreads(2);
    const index = JSON.parse(await fs.readFile(`${dir}/index.json`, "utf8"));
    const newer = JSON.stringify({ ...index, version: 3 });
    await fs.writeFile(`${dir}/index.json`, newer);
    const state = await loadPersistedState(dir);
    expect(state?.sessions.length).toBe(2);
    expect(problems).toEqual(["newer-version"]);
    if (!state) throw new Error("nothing loaded");
    await savePersistedState({ ...state, sessions: [] }, dir);
    expect(await fs.readFile(`${dir}/index.json`, "utf8")).toBe(newer);
    // Nor when only the backup is left
    await fs.writeFile(`${dir}/index.json`, "{ broken");
    await fs.writeFile(`${dir}/index.json.bak`, newer);
    await loadPersistedState(dir);
    await savePersistedState({ ...state, sessions: [] }, dir);
    expect(await fs.readFile(`${dir}/index.json`, "utf8")).toBe("{ broken");
    expect(await fs.readFile(`${dir}/index.json.bak`, "utf8")).toBe(newer);
    // Saving works again once the data is of this version
    await fs.writeFile(`${dir}/index.json`, JSON.stringify(index));
    await loadPersistedState(dir);
    await savePersistedState({ ...state, activeSessionId: "" }, dir);
    expect(await fs.readFile(`${dir}/index.json`, "utf8")).toContain('"activeSessionId": ""');
  });

  test("a damaged index is kept aside and threads are rebuilt from their files", async () => {
    await saveThreads(3);
    await fs.unlink(`${dir}/index.json.bak`);
    await fs.writeFile(`${dir}/index.json`, "{ broken");
    const state = await loadPersistedState(dir);
    expect(state?.sessions.map((s) => s.title).sort()).toEqual(["hello 0", "hello 1", "hello 2"]);
    expect(problems).toEqual(["index-recovered"]);
    const kept = (await fs.readdir(dir)).find((n) => n.startsWith("index.json.corrupt-"));
    expect(await fs.readFile(`${dir}/${kept}`, "utf8")).toBe("{ broken");
  });

  test("threads missing from the index are found again", async () => {
    await saveThreads(2);
    await fs.writeFile(`${dir}/threads/lost.jsonl`, `${JSON.stringify(message("x", "lost one"))}\n`);
    const state = await loadPersistedState(dir);
    expect(state?.sessions.find((s) => s.id === "lost")?.title).toBe("lost one");
  });

  test("an unreadable thread is reported and never overwritten", async () => {
    await saveThreads(2);
    // A folder in place of the file makes every read fail
    await fs.unlink(`${dir}/threads/${tid(1)}.jsonl`);
    await fs.mkdir(`${dir}/threads/${tid(1)}.jsonl`);
    const state = await loadPersistedState(dir);
    const broken = state?.sessions.find((s) => s.id === tid(1));
    expect(broken?.messagesLoaded).toBe(false);
    expect(broken?.loadError).toBe(true);
    expect(problems).toEqual(["read-failed"]);
    await savePersistedState(state!, dir);
    expect((await fs.stat(`${dir}/threads/${tid(1)}.jsonl`)).isDirectory()).toBe(true);
  });

  test("a failed save is reported", async () => {
    const store = createAppStore(false);
    store.sessions.set([thread(1)]);
    await fs.writeFile(`${dir}/file`, "x");
    await savePersistedState(snapshotAppStore(store), `${dir}/file`);
    expect(problems).toEqual(["save-failed"]);
  });

  test("mirroring a desktop neither persists its threads nor drops this device's own", () => {
    const store = createAppStore(false);
    store.sessions.set([thread(1)]);
    store.activeSessionId.set(tid(1));
    mirrorRemoteSessions(store, [thread(7)], tid(7));
    mirrorRemoteSessions(store, [thread(8)], tid(8));
    store.draft.set("for the desktop");
    store.draft.set("for this phone", tid(1));
    expect(Object.entries(snapshotAppStore(store).composer).map(([id, c]) => [id, c.draft])).toEqual([
      [tid(1), "for this phone"],
    ]);
    expect(store.activeSessionId()).toBe(tid(8));
    expect(snapshotAppStore(store).sessions.map((s) => s.id)).toEqual([tid(1)]);
    restoreLocalSessions(store);
    expect(store.sessions().map((s) => s.id)).toEqual([tid(1)]);
    expect(store.activeSessionId()).toBe(tid(1));
  });
});
