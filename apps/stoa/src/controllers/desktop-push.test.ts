import { afterEach, beforeEach, expect, test } from "nsh/test";
import { joinSessionParts, type RemoteDesktopSnapshot, sessionPartsSince } from "@stoa/core/protocol";
import type { OpenWork } from "../remote-sessions";
import { withOpenThread, withOpenWork } from "../remote-sessions";
import { type AppStore, createAppStore, makeSession } from "../store/useAppStore";
import type { ChatMessage, Session } from "../types";
import { registerDesktopPush } from "./desktop-push";

const SPEED = 20;
const real = { setTimeout: globalThis.setTimeout, now: Date.now };
beforeEach(() => {
  const start = real.now();
  Date.now = () => start + (real.now() - start) * SPEED;
  globalThis.setTimeout = ((work: () => void, ms = 0) => real.setTimeout(work, ms / SPEED)) as typeof setTimeout;
});
afterEach(() => {
  Date.now = real.now;
  globalThis.setTimeout = real.setTimeout;
});
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const step = (id: string) => ({
  id,
  name: "edit_file",
  args: JSON.stringify({ path: `src/${id}.ts`, old_str: "a".repeat(600), new_str: "b".repeat(900) }),
  result: "ok ".repeat(200),
  status: "done" as const,
});
const message = (id: string, isReply: boolean): ChatMessage => ({
  id,
  role: isReply ? "assistant" : "user",
  content: "word ".repeat(isReply ? 500 : 60),
  ...(isReply
    ? {
        toolCalls: [1, 2, 3, 4].map((n) => step(`${id}-${n}`)),
        deliverables: [{ path: `src/${id}-1.ts`, action: "edited" as const, toolCallId: `${id}-1`, timestamp: 1 }],
      }
    : {}),
});

type Threads = NonNullable<RemoteDesktopSnapshot["sessions"]>;

/** A computer with two long threads that a phone looks at, and what its gateway is told. */
function desk(threads: Session[] = ["a", "b"].map((id, i) => ({
  ...makeSession(id),
  id,
  updatedAt: 10 - i,
  messages: Array.from({ length: 60 }, (_, n) => message(`${id}${n}`, n % 2 === 1)),
}))) {
  const store = createAppStore(false);
  store.sessions.set(threads);
  store.activeSessionId.set(threads[0].id);
  store.remoteThreadIds.set(threads.slice(0, 2).map((t) => t.id));
  store.phoneAccess.set(true);
  store.gatewayRunning.set(true);
  const sent: RemoteDesktopSnapshot[] = [];
  registerDesktopPush({ store, send: (snapshot) => sent.push(JSON.parse(JSON.stringify(snapshot)) as RemoteDesktopSnapshot) });
  return { store, sent, stop: () => store.gatewayRunning.set(false) };
}

/** What goes to a phone for these states: all threads each time, or only what changed of them. */
function traffic(sent: RemoteDesktopSnapshot[], from: number) {
  let base: { rev: string; sessions: Threads } | null = null;
  const withThreads: Array<{ whole: number; parts: number }> = [];
  sent.forEach(({ sessions, sessionsRev }, i) => {
    if (!sessions) return;
    const parts = base && sessionPartsSince(base.rev, base.sessions, sessions);
    if (base && parts) expect(joinSessionParts(base.sessions, parts)).toEqual(sessions);
    base = { rev: sessionsRev, sessions };
    if (i >= from) withThreads.push({ whole: JSON.stringify(sessions).length, parts: JSON.stringify(parts ?? sessions).length });
  });
  const sum = (of: "whole" | "parts") => withThreads.reduce((n, t) => n + t[of], 0);
  return { sends: withThreads.length, whole: sum("whole"), parts: sum("parts") };
}

const changeReply = (store: AppStore, over: (m: ChatMessage) => Partial<ChatMessage>) =>
  store.sessions.update((list) =>
    list.map((s) =>
      s.id === "a"
        ? { ...s, updatedAt: (s.updatedAt ?? 0) + 1, messages: s.messages.map((m, i) => (i === 59 ? { ...m, ...over(m) } : m)) }
        : s,
    ),
  );
const openWork = (store: AppStore, work: OpenWork) => {
  store.remoteThreadIds.update((ids) => withOpenThread(ids, work.sessionId));
  store.remoteOpenWorks.update((open) => withOpenWork(open, work));
};

test("while a reply runs, a phone is sent its new steps and not the open threads again", async () => {
  const { store, sent, stop } = desk();
  await wait(400);
  const from = sent.length;
  expect(traffic(sent, 0).sends).toBe(1);
  store.runningIds.set(["a"]);
  for (let n = 0; n < 10; n++) {
    changeReply(store, (m) => ({ toolCalls: [...(m.toolCalls ?? []), step(`new-${n}`)] }));
    await wait(2000);
  }
  store.runningIds.set([]);
  await wait(3000);
  stop();
  const { sends, whole, parts } = traffic(sent, from);
  expect(sends).toBeGreaterThan(4);
  expect(sends).toBeLessThan(12);
  // Ten steps of 2 KB, beside a text and the names of what stays
  expect(parts).toBeLessThan(100_000);
  expect(parts * 20).toBeLessThan(whole);
});

test("a phone that opens a reply's changes gets them once, and nothing when the computer stops sending them", async () => {
  const { store, sent, stop } = desk();
  await wait(400);
  const from = sent.length;
  openWork(store, { sessionId: "a", messageId: "a59" });
  await wait(400);
  const opened = traffic(sent, from);
  expect(opened.sends).toBe(1);
  expect(opened.parts * 20).toBeLessThan(opened.whole);
  const work = () => sent.findLast((s) => s.sessions)?.sessions?.[0].messages.at(-1)?.work;
  expect(work()?.files.length).toBe(1);
  await wait(12_000);
  expect(store.remoteOpenWorks()).toEqual([]);
  expect(traffic(sent, from).sends).toBe(1);
  // Whoever has this version of the threads has the changes too
  openWork(store, { sessionId: "a", messageId: "a59" });
  await wait(12_000);
  expect(traffic(sent, from).sends).toBe(1);
  // The threads went on without them, so now they are missing
  changeReply(store, () => ({ content: "more" }));
  await wait(400);
  expect(work()).toBeUndefined();
  openWork(store, { sessionId: "a", messageId: "a59" });
  await wait(400);
  expect(work()?.files.length).toBe(1);
  stop();
});

test("asking again what can be done with a reply sends that, and no threads", async () => {
  const { store, sent, stop } = desk();
  await wait(400);
  const from = sent.length;
  const actions = { undoable: [], offer: null, done: null };
  store.workActions.set({ a59: actions });
  store.remoteAskedActions.set([{ sessionId: "a", messageId: "a59" }]);
  await wait(12_000);
  stop();
  expect(sent.slice(from).some((s) => s.workActions?.a59)).toBe(true);
  expect(traffic(sent, from).sends).toBe(0);
});

test("the computer says how many of its threads it does not list", async () => {
  const { sent, stop } = desk(Array.from({ length: 27 }, (_, i) => ({ ...makeSession(`t${i}`), id: `t${i}`, updatedAt: 100 - i })));
  await wait(400);
  stop();
  expect([sent.at(-1)?.hiddenThreads, sent.at(-1)?.sessions?.length]).toEqual([7, 20]);
});
