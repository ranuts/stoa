import { afterEach, expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { MAX_RUNS, createTurnController } from "./controllers/turn-controller";
import { runTask } from "./controllers/scheduler";
import type { MergeResult, WorkCopies } from "./harness/work-copy";
import { createAppStore, makeSession } from "./store/useAppStore";
import type { WorkCopy } from "./types";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Git as far as the threads can tell: folders in /git are projects, and `changes` is what a copy holds. */
function fakeCopies() {
  const there = new Set<string>();
  const next: { changes: string[]; ignored: string[]; merge: (copy: WorkCopy) => MergeResult } = {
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
