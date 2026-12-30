import { afterEach, expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { MAX_RUNS, createTurnController } from "./controllers/turn-controller";
import { inFolder } from "./controllers/session-actions";
import { missingChangesNote } from "./harness/rag";
import { changedFiles, keepUndone, withUndoneStep } from "./task-state";
import { runTask } from "./controllers/scheduler";
import type { MergeResult, WorkCopies } from "./harness/work-copy";
import { createAppStore, makeSession } from "./store/useAppStore";
import type { ChatMessage, WorkCopy } from "./types";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Git as far as the threads can tell: folders in /git are projects, and `changes` is what a copy holds. */
function fakeCopies() {
  const there = new Set<string>();
  const next: {
    changes: string[];
    ignored: string[];
    keep: () => string | null;
    merge: (copy: WorkCopy) => MergeResult;
  } = {
    keep: () => null,
    changes: [],
    ignored: [],
    merge: (copy) => ({ state: "merged", files: next.changes, copy: { ...copy, changed: 0 } }),
  };
  const git: WorkCopies = {
    projectOf: async (dir) => (dir.startsWith("/git/") ? { root: dir.split("/").slice(0, 3).join("/"), prefix: "" } : null),
    createWorkCopy: async (folder, project, id): Promise<WorkCopy> => {
      const root = `/copies/${id}`;
      there.add(root);
      return { root, project: folder, repo: project.root, prefix: "", base: "0" };
    },
    changesInCopy: async () => next.changes,
    ignoredInCopy: async () => next.ignored,
    removeCopiesOf: async () => undefined,
    isCopyThere: async (copy) => there.has(copy.root),
    mergeWorkCopy: async (copy) => next.merge(copy),
    keepCommits: async () => next.keep(),
    removeWorkCopy: async (copy) => void there.delete(copy.root),
  };
  return { git, there, next };
}

/** A desktop with one thread for each folder, and a model that waits for `reply` before each answer. */
function desk(...folders: string[]) {
  const store = createAppStore(false);
  store.locale.set("en");
  const threads = folders.map((workspaceDir, i) => ({ ...makeSession(`T${i}`), workspaceDir }));
  store.sessions.set(threads);
  store.activeSessionId.set(threads[0].id);
  store.routeTarget.set("cloud");
  store.webSearchEnabled.set(false);
  store.cloudConfig.set({ baseUrl: "https://fake.test/v1", apiKey: "k", model: "fake" });
  const asked: string[] = [];
  const answers: Array<(text: string) => void> = [];
  const notices: string[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    asked.push(messages.at(-1)?.content ?? "");
    const at = asked.length - 1;
    const content = await new Promise<string>((resolve, reject) => {
      answers[at] = resolve;
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const choices = [{ delta: { content }, finish_reason: "stop" }];
    return new Response(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const copies = fakeCopies();
  const turns = createTurnController({
    desktop: true,
    store,
    updateSession: (id, fn) => store.sessions.update((list) => list.map((s) => (s.id === id ? fn(s) : s))),
    openDrawer: () => undefined,
    showNotice: (text) => void notices.push(text),
    executeSlashCommand: () => undefined,
    requestToolApproval: async () => ({ decision: "allow-once" }),
    requestAskUser: async () => "",
    requestWebSetup: async () => "local-only",
    onToggleChromeMcp: async () => undefined,
    onRefreshModelsAndGgufs: async () => undefined,
    onStartModel: async () => null,
    onNotifyIfBackground: () => undefined,
    onActivity: () => undefined,
    consumeIdleUnloadedModelId: () => null,
    cancelPendingPrompts: () => undefined,
    workCopies: copies.git,
  });
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(done()).toBe(true);
  };
  return {
    store, turns, asked, notices, until, copies,
    ids: threads.map((t) => t.id),
    send: (at: number, text = `from ${at}`) => void turns.sendPrompt(text, threads[at].id, []),
    reply: async (request: number, text = "ok") => {
      await until(() => asked.length >= request);
      answers[request - 1](text);
    },
    thread: (at: number) => {
      const found = store.sessions().find((s) => s.id === threads[at].id);
      if (!found) throw new Error("no such thread");
      return found;
    },
    settled: () => until(() => !store.isGenerating() && store.startingIds().length === 0),
  };
}

test("a second thread in the same project works in a copy, which the user merges", async () => {
  const d = desk("/git/app", "/git/app");
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.until(() => d.asked.length === 2);
  const root = `/copies/${d.ids[1]}`;
  expect(d.asked[0]).toContain("/git/app");
  expect(d.asked[0]).not.toContain("separate copy");
  expect(d.asked[1]).toContain(`Bound workspace: ${root}`);
  expect(d.asked[1]).toContain("separate copy of /git/app");

  d.copies.next.changes = ["a.ts", "b.ts"];
  await d.reply(2, `Changed ${root}/a.ts`);
  await d.until(() => d.thread(1).workCopy?.changed === 2);
  // The other thread still changes files where the merge would put them
  await d.turns.mergeCopy(d.ids[1]);
  expect(d.notices.at(-1)).toContain("Another conversation");
  expect(d.thread(1).workCopy).toBeDefined();

  await d.reply(1);
  await d.settled();
  expect(d.thread(0).workCopy).toBe(undefined);
  await d.turns.mergeCopy(d.ids[1]);
  expect(d.thread(1).workCopy).toBe(undefined);
  expect(d.thread(1).messages[1].content).toBe("Changed /git/app/a.ts");
  expect(d.copies.there.size).toBe(0);
});

test("the thread goes on in its copy until that is merged, and a conflict keeps it", async () => {
  const d = desk("/git/app", "/git/app");
  d.copies.next.changes = ["a.ts"];
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.reply(1);
  await d.reply(2);
  await d.settled();
  const copy = d.thread(1).workCopy;
  if (!copy) throw new Error("no copy");
  d.copies.next.merge = () => ({ state: "conflict", files: ["a.ts"], copy: { ...copy, base: "1", conflicts: ["a.ts"] } });
  await d.turns.mergeCopy(d.ids[1]);
  expect(d.thread(1).workCopy?.conflicts).toEqual(["a.ts"]);
  d.send(1, "resolve it");
  await d.until(() => d.asked.length === 3);
  expect(d.asked[2]).toContain(`Bound workspace: ${copy.root}`);
  await d.reply(3);
  await d.settled();
  await d.turns.discardCopy(d.ids[1]);
  expect([d.thread(1).workCopy, d.copies.there.size]).toEqual([undefined, 0]);
});

test("a copy in which nothing changed goes by itself", async () => {
  const d = desk("/git/app", "/git/app");
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.reply(2);
  await d.until(() => d.copies.there.size === 0 && d.thread(1).workCopy === undefined);
  await d.reply(1);
  await d.settled();
});

/** Two threads in one project; the second one has answered in its copy. */
async function answeredInCopy(set: (next: ReturnType<typeof fakeCopies>["next"]) => void) {
  const d = desk("/git/app", "/git/app");
  set(d.copies.next);
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.reply(2);
  await d.until(() => d.store.runningIds().length === 1);
  await d.reply(1);
  await d.settled();
  return d;
}

test("the user is told which branch has the commits of a copy that goes by itself", async () => {
  const d = await answeredInCopy((next) => (next.keep = () => "stoa/fix-1"));
  await d.until(() => d.copies.there.size === 0);
  expect(d.asked[1]).toContain("Do not commit in this copy");
  expect(d.notices.at(-1)).toBe(en.workCopy.commitsKept.replace("{{branch}}", "stoa/fix-1"));
});

test("a copy whose commits could not be kept stays", async () => {
  const d = await answeredInCopy((next) => {
    next.keep = () => {
      throw new Error("disk full");
    };
  });
  await new Promise((r) => setTimeout(r, 50));
  expect([d.copies.there.size, d.thread(1).workCopy !== undefined]).toEqual([1, true]);
  await d.turns.mergeCopy(d.ids[1]);
  expect(d.notices.at(-1)).toContain("disk full");
  expect([d.copies.there.size, d.thread(1).workCopy !== undefined]).toEqual([1, true]);
});

test("merging tells which branch has the commits, and discarding does not look for any", async () => {
  let kept = 0;
  const d = await answeredInCopy((next) => {
    next.changes = ["a.ts"];
    next.keep = () => `stoa/fix-${++kept}`;
  });
  await d.until(() => d.thread(1).workCopy?.changed === 1);
  expect(kept).toBe(0);
  await d.turns.mergeCopy(d.ids[1]);
  expect(d.notices.at(-1)).toContain("Merged into the original folder. Files: 1. Commits made in the separate copy are on the new branch stoa/fix-1");
  expect([d.copies.there.size, kept]).toEqual([0, 1]);

  const other = await answeredInCopy((next) => {
    next.changes = ["a.ts"];
    next.keep = () => `stoa/fix-${++kept}`;
  });
  await other.until(() => other.thread(1).workCopy?.changed === 1);
  await other.turns.discardCopy(other.ids[1]);
  expect([other.copies.there.size, kept]).toEqual([0, 1]);
});

test("files that git ignores keep the copy, also after the rest was merged", async () => {
  const d = desk("/git/app", "/git/app");
  d.copies.next.ignored = [".env"];
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.reply(2);
  await d.until(() => d.thread(1).workCopy?.ignored?.[0] === ".env");
  await d.reply(1);
  await d.settled();
  d.copies.next.changes = ["a.ts"];
  await d.turns.mergeCopy(d.ids[1]);
  expect([d.thread(1).workCopy?.changed, d.thread(1).workCopy?.ignored]).toEqual([0, [".env"]]);
  expect(d.copies.there.size).toBe(1);
  await d.turns.discardCopy(d.ids[1]);
  expect(d.copies.there.size).toBe(0);
});

test("two folders of one git project count as the same place", async () => {
  const d = desk("/git/app/web", "/git/app/server");
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.until(() => d.asked.length === 2);
  expect(d.asked[1]).toContain("separate copy of /git/app/server");
  await d.reply(1);
  await d.reply(2);
  await d.settled();
});

test("without git the second thread waits for the folder, and one that needs another folder passes it", async () => {
  const d = desk("/plain/app", "/plain/app/src", "/plain/other");
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.until(() => d.store.queued().length === 1);
  expect(d.notices.at(-1)).toContain("“src”");
  d.send(2);
  await d.until(() => d.asked.length === 2);
  expect(d.asked[1]).toContain("from 2");
  await d.reply(1);
  await d.until(() => d.asked.length === 3);
  expect(d.asked[2]).toContain("from 1");
  await d.reply(2);
  await d.reply(3);
  await d.settled();
  expect(d.store.sessions().map((s) => s.messages.length)).toEqual([2, 2, 2]);
});

test("a scheduled run waits for the folder instead of leaving a copy that nobody merges", async () => {
  const d = desk("/git/app", "/git/app");
  d.store.scheduledTasks.set([
    { id: "t", title: "T", prompt: "nightly", intervalMins: 60, enabled: true, threadId: d.ids[1] },
  ]);
  d.send(0);
  await d.until(() => d.asked.length === 1);
  runTask(d.store, d.store.scheduledTasks()[0], (text, id) => void d.turns.sendPrompt(text, id, []));
  await d.until(() => d.store.queued().length === 1);
  expect(d.copies.there.size).toBe(0);
  await d.reply(1);
  await d.reply(2);
  await d.settled();
  // It is still known as the run of its task
  expect(d.store.scheduledTasks()[0].runMessageId).toBe(d.thread(1).messages[0].id);
});

test("only so many threads are answered at once, and stopping one lets the next start", async () => {
  const d = desk(...Array.from({ length: MAX_RUNS + 1 }, () => ""));
  for (let i = 0; i <= MAX_RUNS; i++) d.send(i);
  await d.until(() => d.asked.length === MAX_RUNS);
  expect(d.store.queued().map((q) => q.sessionId)).toEqual([d.ids[MAX_RUNS]]);
  d.turns.abortTurn(d.ids[1]);
  await d.until(() => d.asked.length === MAX_RUNS + 1);
  expect([...d.store.runningIds()].sort()).toEqual(d.ids.filter((_, i) => i !== 1).sort());
  for (const request of [1, 3, 4]) await d.reply(request);
  await d.settled();
  expect(d.thread(1).messages[1].interrupted).toBe(true);
});

test("a local model answers one thread at a time", async () => {
  const d = desk("", "");
  d.store.routeTarget.set("local");
  const chat = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) =>
    init?.body ? chat(url, init) : Promise.resolve(new Response('{"status":"ok"}'))) as typeof fetch;
  d.send(0);
  await d.until(() => d.asked.length === 1);
  d.send(1);
  await d.until(() => d.store.queued().length === 1);
  await d.reply(1);
  await d.until(() => d.asked.length === 2);
  await d.reply(2);
  await d.settled();
});

test("the page shows who waits, runs and queues, and what can be done with the changes of a copy", async () => {
  const app = await open("./parallel-threads.fixture.tsx", { platform: "macos", width: 1100, height: 800 });
  const has = (text: string) => app.texts().includes(text);
  expect([has(en.task.groupWaiting), has(en.task.groupActive), has(en.task.queued)]).toEqual([true, true, true]);
  expect(has("Changed files in a separate copy: 3")).toBe(true);
  await app.press(en.workCopy.merge);
  expect(has("did merge")).toBe(true);
  // Discarding takes a second press, and can be called off
  await app.press(en.workCopy.discard);
  await app.press(en.common.cancel);
  expect(has("did merge")).toBe(true);
  await app.press(en.workCopy.discard);
  await app.press(en.workCopy.discard);
  expect(has("did discard")).toBe(true);
  await app.press("conflict");
  expect(has("src/settings/page.tsx, locales/en.json")).toBe(true);
  await app.press(en.workCopy.resolve);
  expect(has("did resolve")).toBe(true);
  // A picture cannot be resolved, only taken from one side
  await app.press("picture");
  expect(has("Cannot be combined; merging takes this conversation's version: logo.png")).toBe(true);
  expect([has(en.workCopy.resolve), has(en.workCopy.merge)]).toEqual([false, true]);
  await app.press("ignored");
  expect(has("Ignored by git, so not merged: .env, node_modules/")).toBe(true);
  expect([has(en.workCopy.barOnlyIgnored), has(en.workCopy.merge)]).toEqual([true, false]);
  await app.press(en.workCopy.discard);
  expect(has(en.workCopy.discardIgnoredAsk)).toBe(true);
  await app.press(en.common.cancel);
  // The request of the other conversation is answered on its own page
  await app.press(en.task.look);
  expect(app.texts().some((text) => text.includes("rm -rf build"))).toBe(true);
  expect(has(en.workCopy.merge)).toBe(false);
});

const wrote = (path: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m-${path}`,
  role: "assistant",
  content: "Done",
  toolCalls: [
    { id: `w-${path}`, name: "write_text_file", args: JSON.stringify({ path, content: "x" }), result: '{"ok":true}' },
  ],
  ...extra,
});
const ask: ChatMessage = { id: "u", role: "user", content: "Do it" };
const copyFor = (id: string): WorkCopy => ({ root: `/copies/${id}`, project: "/git/app", repo: "/git/app", prefix: "", base: "0" });

test("discarding is asked about one copy, and pressing it in the next conversation asks again", async () => {
  const app = await open("./parallel-threads.fixture.tsx", { platform: "macos", width: 1100, height: 800 });
  const has = (text: string) => app.texts().includes(text);
  await app.press("uncounted");
  expect(has(en.workCopy.barOnlyIgnored)).toBe(false);
  expect(has(en.workCopy.merge)).toBe(true);
  await app.press(en.workCopy.discard);
  expect(has(en.workCopy.discardUncounted)).toBe(true);
  await app.press("other copy");
  expect(has(en.workCopy.discardUncounted)).toBe(false);
  await app.press(en.workCopy.discard);
  expect(has("did discard")).toBe(false);
});

test("what a copy holds is counted at launch and unknown while a reply works in it", async () => {
  const d = desk("/git/app", "/git/other");
  d.store.sessions.update((list) => list.map((s, i) => (i === 0 ? { ...s, workCopy: copyFor(s.id) } : s)));
  d.copies.there.add(`/copies/${d.ids[0]}`);
  d.copies.next.changes = ["a.ts", "b.ts"];
  await d.turns.startWaiting();
  await d.until(() => d.thread(0).workCopy?.changed === 2);
  d.send(0);
  await d.until(() => d.asked.length === 1);
  expect(d.thread(0).workCopy?.changed).toBe(undefined);
  await d.reply(1);
  await d.until(() => d.thread(0).workCopy?.changed === 2);
  await d.settled();
});

test("discarded changes are no longer shown as made, and the model is told", async () => {
  const d = desk("/git/app");
  const root = `/copies/${d.ids[0]}`;
  d.store.sessions.update((list) =>
    list.map((s) => ({ ...s, workCopy: copyFor(s.id), messages: [ask, wrote("/git/app/merged.ts"), { ...ask, id: "u2" }, wrote(`${root}/a.ts`)] })),
  );
  await d.turns.discardCopy(d.ids[0]);
  const { messages } = d.thread(0);
  expect(messages.map((m) => m.filesElsewhere)).toEqual([undefined, undefined, undefined, "discarded"]);
  expect(missingChangesNote(d.thread(0))).toContain("/git/app/a.ts");
  expect(missingChangesNote(d.thread(0))).not.toContain("merged.ts");
});

test("redoing an earlier reply says that the copy's changes stay in the first conversation", async () => {
  const d = desk("/git/app");
  const root = `/copies/${d.ids[0]}`;
  d.store.sessions.update((list) =>
    list.map((s) => ({
      ...s,
      workCopy: copyFor(s.id),
      messages: [ask, wrote(`${root}/a.ts`), { ...ask, id: "u2" }, wrote(`${root}/b.ts`), { ...ask, id: "u3" }, wrote(`${root}/c.ts`)],
    })),
  );
  void d.turns.handleRegenerate(`m-${root}/b.ts`);
  await d.until(() => d.asked.length === 1);
  expect(d.notices).toContain(en.workCopy.forkedWithout);
  expect(d.asked[0]).toContain("made in another conversation");
  expect(d.store.activeSession().messages[1].filesElsewhere).toBe("original");
  expect(d.thread(0).messages[1].filesElsewhere).toBe(undefined);
  await d.reply(1);
  await d.settled();
});

test("retrying a failed reply keeps what it did, one version back", async () => {
  const d = desk("/git/app");
  d.store.sessions.update((list) => list.map((s) => ({ ...s, messages: [ask, wrote("/git/app/a.ts", { content: "", error: "Overloaded" })] })));
  void d.turns.handleRegenerate("m-/git/app/a.ts");
  await d.reply(1, "Second try");
  await d.settled();
  const reply = () => d.thread(0).messages[1];
  expect([reply().content, reply().versions?.length]).toEqual(["Second try", 2]);
  d.turns.handleSwitchVersion(reply().id, 0);
  expect([reply().toolCalls?.length, reply().error]).toEqual([1, "Overloaded"]);
});

test("a request can be stopped before its reply begins, and goes back to the composer", async () => {
  const d = desk("/git/app", "/git/app");
  d.send(0);
  await d.until(() => d.asked.length === 1);
  const make = d.copies.git.createWorkCopy;
  let go = () => {};
  const waits = new Promise<void>((resolve) => (go = resolve));
  d.copies.git.createWorkCopy = async (...args) => (await waits, make(...args));
  d.send(1, "second");
  await d.until(() => d.store.startingIds().includes(d.ids[1]));
  d.turns.abortTurn(d.ids[1]);
  go();
  await d.until(() => d.store.startingIds().length === 0);
  expect([d.asked.length, d.store.draft.of(d.ids[1]), d.thread(1).messages.length]).toEqual([1, "second", 0]);
  expect(d.copies.there.size).toBe(0);
  await d.reply(1);
  await d.settled();
});

test("another folder means the program starts a new conversation there", () => {
  const s = { ...makeSession("T"), workspaceDir: "/git/app/web", cliSessionIds: { claude: "c" }, cliSyncedIds: { claude: "m" } };
  expect(inFolder(s, "/git/app").cliSessionIds).toBe(undefined);
  expect(inFolder(s, "/git/app/web").cliSessionIds).toEqual({ claude: "c" });
});

test("only work that the copy alone has counts as discarded, also when its paths are within the folder", async () => {
  const d = desk("/git/app");
  d.store.sessions.update((list) =>
    list.map((s) => ({
      ...s,
      workCopy: { ...copyFor(s.id), since: 100 },
      messages: [ask, wrote("src/before.ts", { startedAt: 50 }), { ...ask, id: "u2" }, wrote("src/after.ts", { startedAt: 150 })],
    })),
  );
  await d.turns.discardCopy(d.ids[0]);
  expect(d.thread(0).messages.map((m) => m.filesElsewhere)).toEqual([undefined, undefined, undefined, "discarded"]);
  const again = { messages: [...d.thread(0).messages, wrote("src/after.ts", { id: "again" })] };
  expect(missingChangesNote(again)).toBe("");
});

test("merged work stays merged when the rest of the copy is discarded later", async () => {
  const d = desk("/git/app");
  d.copies.there.add(`/copies/${d.ids[0]}`);
  d.copies.next.ignored = [".env"];
  d.store.sessions.update((list) =>
    list.map((s) => ({ ...s, workCopy: { ...copyFor(s.id), since: 100 }, messages: [ask, wrote("src/a.ts", { startedAt: 150 })] })),
  );
  await d.turns.mergeCopy(d.ids[0]);
  await d.turns.discardCopy(d.ids[0]);
  expect(d.thread(0).workCopy).toBe(undefined);
  expect(d.thread(0).messages[1].filesElsewhere).toBe(undefined);
});

test("a request stopped while its folder is looked up does not run later", async () => {
  const d = desk("/plain/app", "/plain/app");
  d.send(0);
  await d.until(() => d.asked.length === 1);
  let go = () => {};
  const waits = new Promise<void>((resolve) => (go = resolve));
  const projectOf = d.copies.git.projectOf;
  d.copies.git.projectOf = async (dir) => (await waits, projectOf(dir));
  d.send(1, "second");
  await d.until(() => d.store.startingIds().includes(d.ids[1]));
  d.turns.abortTurn(d.ids[1]);
  go();
  await d.until(() => d.store.startingIds().length === 0);
  expect([d.store.queued().length, d.store.draft.of(d.ids[1])]).toEqual([0, "second"]);
  await d.reply(1);
  await d.settled();
  expect(d.asked.length).toBe(1);
});

test("a reply remembers which of its files were undone", () => {
  const m = wrote("a.ts", { deliverables: [{ path: "a.ts", action: "created", toolCallId: "w-a.ts", timestamp: 1 }] });
  const undone = withUndoneStep(m, "w-a.ts");
  expect([changedFiles(undone)[0].writes[0].undone, undone.deliverables?.[0].undone]).toEqual([true, true]);
  expect(withUndoneStep(m, "another")).toBe(m);
});

test("undoing reaches the tries that are not on screen, and lasts while the reply goes on", () => {
  const first = wrote("a.ts");
  const second = wrote("b.ts");
  const m = { ...second, versions: [{ content: "", toolCalls: first.toolCalls }, { content: "", toolCalls: second.toolCalls }] };
  const undone = withUndoneStep(m, "w-a.ts");
  expect(undone.toolCalls?.[0].undone).toBe(undefined);
  expect(undone.versions?.map((v) => v.toolCalls?.[0].undone)).toEqual([true, undefined]);
  const shown = withUndoneStep(first, "w-a.ts").toolCalls;
  const next = [...(first.toolCalls ?? []), ...(second.toolCalls ?? [])];
  expect(keepUndone(next, shown, (call) => call.id).map((call) => call.undone)).toEqual([true, undefined]);
});

test("an earlier try made in the project is not discarded with the copy of a later one", async () => {
  const d = desk("/git/app");
  const early = { content: "", startedAt: 50, toolCalls: wrote("src/v1.ts").toolCalls };
  const late = { content: "", startedAt: 150, toolCalls: wrote("src/v2.ts").toolCalls };
  d.store.sessions.update((list) =>
    list.map((s) => ({
      ...s,
      workCopy: { ...copyFor(s.id), since: 100 },
      messages: [ask, wrote("src/v2.ts", { startedAt: 150, versions: [early, late], activeVersionIndex: 1 })],
    })),
  );
  await d.turns.discardCopy(d.ids[0]);
  expect(d.thread(0).messages[1].versions?.map((v) => v.filesElsewhere)).toEqual([undefined, "discarded"]);
});

test("a file written again under its whole path is not called missing", () => {
  const messages = [wrote("src/a.ts", { filesElsewhere: "discarded" }), wrote("/git/app/src/a.ts")];
  expect(missingChangesNote({ messages, workspaceDir: "/git/app" })).toBe("");
});

test("what is typed while the open thread asks answers it, unless a request has to be decided first", async () => {
  const d = desk("/git/app", "/git/app");
  const answers: string[] = [];
  const type = (text: string) => {
    d.store.draft.set(text);
    return d.turns.sendPrompt();
  };
  const ask = (at: number) => d.store.questions.set([{
    id: `q${at}`,
    sessionId: d.ids[at],
    question: "Which folder?",
    options: [],
    resolve: (answer) => {
      answers.push(answer);
      d.store.questions.set([]);
    },
  }]);
  ask(0);
  await type("the second one");
  expect(answers).toEqual(["the second one"]);
  expect(d.store.draft()).toBe("");
  expect(d.asked.length).toBe(0);

  // The question of another thread is not on screen
  ask(1);
  void type("a new request");
  await d.until(() => d.asked.length === 1);
  expect(answers.length).toBe(1);

  ask(0);
  d.store.approvals.set([{
    id: "a",
    sessionId: d.ids[0],
    req: { toolName: "run_shell", summary: "Run", detail: "$ ls", riskLevel: "normal" },
    resolve: () => undefined,
  }]);
  await type("for later");
  expect(answers.length).toBe(1);
  expect(d.store.queued().map((q) => q.text)).toEqual(["for later"]);
  d.turns.removeQueued(d.store.queued()[0].id);
  await d.reply(1);
  await d.settled();
});

test("a picture does not keep the text from answering, and stays for the next message", async () => {
  const d = desk("/git/app");
  const answers: string[] = [];
  d.store.questions.set([{
    id: "q",
    sessionId: d.ids[0],
    question: "Which one?",
    options: [],
    resolve: (answer) => void answers.push(answer),
  }]);
  d.store.pendingImages.set([{ id: "i", name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }]);
  d.store.draft.set("the left one");
  await d.turns.sendPrompt();
  expect(answers).toEqual(["the left one"]);
  expect([d.store.draft(), d.store.pendingImages().length]).toEqual(["", 1]);
  expect(d.notices).toEqual([en.notices.answerWithoutFiles]);
});

test("while the app closes, a waiting request stays where it is, and goes on when the app does", async () => {
  const d = desk("/git/app");
  d.send(0, "first");
  await d.until(() => d.asked.length === 1);
  d.send(0, "second");
  await d.until(() => d.store.queued().length === 1);
  d.turns.setClosing(true);
  await d.reply(1);
  await new Promise((r) => setTimeout(r, 100));
  expect([d.asked.length, d.store.queued().length]).toEqual([1, 1]);
  d.turns.setClosing(false);
  await d.reply(2);
  await d.settled();
  expect(d.store.queued()).toEqual([]);
});
