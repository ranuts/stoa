import { expect, test } from "nsh/test";
import { addTask, cancelRunRequest, checkTasks, closeRun, editTask, noteRunRequest, SCHEDULED_PROMPT_TIMEOUT_MS } from "./controllers/scheduler";
import type { ApprovalOutcome } from "./harness";
import { nextRetryAt, type TaskRecord } from "./schedule";
import { createAppStore } from "./store/useAppStore";
import type { ChatMessage } from "./types";

const MIN = 60_000;
const T0 = new Date(2027, 0, 4, 9, 0).getTime();

// Ids stay unique when a test starts the app again
let seq = 0;

/** A desktop whose runs end at once in the way the test says. */
function desk(over: Partial<TaskRecord> = {}) {
  const store = createAppStore(false);
  store.scheduledTasks.set([
    { id: "t", title: "News", prompt: "Read the news", intervalMins: 1440, enabled: true, ...over },
  ]);
  const runs: string[] = [];
  const next: { reply: Partial<ChatMessage> } = { reply: { content: "Done" } };
  const say = (threadId: string, content: string, reply: Partial<ChatMessage>) =>
    store.sessions.update((list) =>
      list.map((s) =>
        s.id === threadId
          ? {
              ...s,
              messages: [
                ...s.messages,
                { id: `u${seq++}`, role: "user", content },
                { id: `a${seq++}`, role: "assistant", content: "", ...reply },
              ],
            }
          : s,
      ),
    );
  const send = (prompt: string, threadId: string) => {
    runs.push(threadId);
    noteRunRequest(store, threadId, `u${seq}`);
    // What a command like /artifact makes of the text
    say(threadId, `Expanded: ${prompt}`, next.reply);
  };
  const tick = (mins: number) => checkTasks(store, send, T0 + mins * MIN);
  /** The minutes at which something started. */
  const startsUntil = (from: number, to: number) => {
    const starts: number[] = [];
    for (let m = from; m <= to; m++) {
      const before = runs.length;
      tick(m);
      if (runs.length > before) starts.push(m);
    }
    return starts;
  };
  return { store, runs, next, say, tick, startsUntil };
}

const failure = { error: "offline" };

test("a failed run is tried again three times, each after a longer wait, in the same thread", () => {
  const d = desk();
  d.next.reply = failure;
  // Each failure is seen one check after it happened
  expect(d.startsUntil(0, 600)).toEqual([0, 3, 14, 45]);
  expect(new Set(d.runs).size).toBe(1);
  expect(d.startsUntil(1440, 1445)).toEqual([1440, 1443]);
});

test("a run that the model declined is not sent again", () => {
  const d = desk();
  d.next.reply = { error: "declined", refused: true };
  expect(d.startsUntil(0, 600)).toEqual([0]);
});

test("a retry that works is the last one", () => {
  const d = desk();
  d.next.reply = failure;
  d.tick(0);
  d.tick(1);
  expect(nextRetryAt(d.store.scheduledTasks()[0])).toBe(T0 + 3 * MIN);
  d.next.reply = { content: "Done" };
  expect(d.startsUntil(2, 600)).toEqual([3]);
});

test("a run the user stopped is not tried again, and neither is one stopped while it waited", () => {
  const stopped = desk();
  stopped.next.reply = { interrupted: true };
  expect(stopped.startsUntil(0, 600)).toEqual([0]);

  const redone = desk();
  redone.next.reply = failure;
  redone.tick(0);
  redone.tick(1);
  redone.say(redone.runs[0], "Read the news", { interrupted: true });
  expect(redone.startsUntil(2, 600)).toEqual([]);
});

test("a failed question of the user's own in the thread is not taken for a failed run", () => {
  const d = desk();
  d.tick(0);
  d.say(d.runs[0], "And yesterday?", failure);
  expect(d.startsUntil(1, 600)).toEqual([]);
});

test("a task that is turned off is not tried again", () => {
  const d = desk();
  d.next.reply = failure;
  d.tick(0);
  d.tick(1);
  d.store.scheduledTasks.update((l) => l.map((t) => ({ ...t, enabled: false })));
  expect(d.startsUntil(2, 600)).toEqual([]);
});

test("a frequent task keeps one thread, and gets a new one when that was deleted", () => {
  const d = desk({ intervalMins: 5 });
  expect(d.startsUntil(0, 20)).toEqual([0, 5, 10, 15, 20]);
  expect(new Set(d.runs).size).toBe(1);
  d.store.sessions.update((list) => list.filter((s) => s.id !== d.runs[0]));
  d.tick(25);
  expect(d.runs[5]).not.toBe(d.runs[0]);
  expect(d.store.sessions().some((s) => s.id === d.runs[5])).toBe(true);
});

test("a task starts beside other conversations, but never beside its own last run", () => {
  const d = desk({ intervalMins: 5 });
  d.store.runningIds.set(["user-chat"]);
  d.tick(0);
  expect(d.runs.length).toBe(1);
  d.store.runningIds.set(["user-chat", d.runs[0]]);
  expect(d.startsUntil(1, 20)).toEqual([]);
  d.store.runningIds.set([]);
  d.tick(21);
  expect(d.runs.length).toBe(2);
});

test("a scheduled task waiting on approval yields after timeout once another scheduled task waits for it", () => {
  const d = desk({ id: "t1", threadId: "s-t1", lastRunAt: T0 });
  d.store.scheduledTasks.update((list) => [
    ...list,
    { id: "t2", title: "Digest", prompt: "Summarize PRs", intervalMins: 60, enabled: true },
  ]);
  const outcomes: ApprovalOutcome[] = [];
  d.store.runningIds.set(["s-t1"]);
  d.store.scheduledTasks.update((list) => list.map((t) => (t.id === "t2" ? { ...t, threadId: "s-t2" } : t)));
  d.store.approvals.set([{
    id: "appr-1",
    sessionId: "s-t1",
    req: {
      toolName: "run_shell",
      summary: "Run shell command",
      detail: "$ ls",
      riskLevel: "normal",
    },
    resolve: (o) => {
      outcomes.push(o);
      d.store.approvals.set([]);
    },
  }]);

  // Before timeout elapses, the approval stays open for the user
  d.store.queued.set([{ id: "q", sessionId: "s-t2", text: "Summarize PRs", supplement: false }]);
  d.tick(0);
  d.tick(Math.floor(SCHEDULED_PROMPT_TIMEOUT_MS / MIN) - 1);
  expect(outcomes.length).toBe(0);

  // Once timeout is reached and t2 waits, t1's approval is safely denied so t2 can run next
  d.tick(Math.ceil(SCHEDULED_PROMPT_TIMEOUT_MS / MIN));
  expect(outcomes.length).toBe(1);
  expect(outcomes[0]?.decision).toBe("deny");
});

test("an interactive user chat waiting on approval is never auto-denied by scheduled tasks", () => {
  const d = desk({ id: "t1", threadId: "s-t1", lastRunAt: T0 - 2000 * MIN });
  const outcomes: ApprovalOutcome[] = [];
  d.store.runningIds.set(["user-chat-1"]);
  d.store.queued.set([{ id: "q", sessionId: "s-t1", text: "waits", supplement: false }]);
  d.store.approvals.set([{
    id: "appr-user",
    sessionId: "user-chat-1",
    req: {
      toolName: "run_shell",
      summary: "Run shell command",
      detail: "$ ls",
      riskLevel: "normal",
    },
    resolve: (o) => outcomes.push(o),
  }]);

  d.tick(0);
  d.tick(30);
  expect(outcomes.length).toBe(0);
});

/** The same threads and tasks in an app that was started again. */
function relaunch(before: ReturnType<typeof desk>, unloaded = false) {
  const after = desk();
  after.store.scheduledTasks.set(before.store.scheduledTasks());
  after.store.sessions.set(
    before.store.sessions().map((s) => (unloaded ? { ...s, messages: [], messagesLoaded: false } : s)),
  );
  return after;
}

test("a run the app was closed during is made up for once after the next start", () => {
  for (const unloaded of [false, true]) {
    const d = desk();
    // How a reply looks that was being written when the app closed
    d.next.reply = { content: "Half", interrupted: true };
    d.tick(0);
    const next = relaunch(d, unloaded);
    expect(next.startsUntil(20, 600)).toEqual([22]);
    expect(next.runs).toEqual(d.runs);
  }
});

test("a run the app was closed during while it was starting is made up for too", () => {
  const d = desk();
  d.tick(0);
  const [thread] = d.store.sessions();
  // Saved as not started, under an id of its own
  d.store.sessions.set([{ ...thread, messages: [] }]);
  d.say(thread.id, "Read the news", { error: "Not started" });
  expect(relaunch(d).startsUntil(20, 600)).toEqual([22]);
});

test("a run that closes the app every time is not started for ever", () => {
  const d = desk();
  d.next.reply = { interrupted: true };
  d.tick(0);
  const second = relaunch(d);
  second.next.reply = { interrupted: true };
  second.tick(20);
  second.tick(22);
  expect(second.runs.length).toBe(1);
  expect(relaunch(second).startsUntil(40, 1400)).toEqual([]);
});

test("a run that ended, or that the user stopped or went on from, is not made up for", () => {
  const ended = desk();
  ended.next.reply = { interrupted: true };
  ended.tick(0);
  closeRun(ended.store, ended.runs[0]);
  expect(relaunch(ended).startsUntil(20, 600)).toEqual([]);

  const wentOn = desk();
  wentOn.next.reply = { interrupted: true };
  wentOn.tick(0);
  const next = relaunch(wentOn);
  next.say(wentOn.runs[0], "Never mind, do this", { content: "Sure" });
  expect(next.startsUntil(20, 600)).toEqual([]);
});

test("a new task waits for its time, and a changed one takes its folder along", () => {
  const d = desk({ enabled: false });
  const task = addTask(d.store, { title: "Check", prompt: "Look", intervalMins: 60, workspaceDir: "/a" }, T0);
  expect(d.startsUntil(1, 61)).toEqual([60]);
  editTask(d.store, task.id, { title: "Check", prompt: "Look", intervalMins: 15, workspaceDir: "/b" }, T0 + 100 * MIN);
  expect(d.store.sessions().find((s) => s.id === d.runs[0])?.workspaceDir).toBe("/b");
  expect(d.startsUntil(101, 116)).toEqual([115]);
});

test("a retry stopped before its reply began does not start again by itself", () => {
  const d = desk();
  d.next.reply = failure;
  d.tick(0);
  d.tick(1);
  let starts = 0;
  const stopped = (_prompt: string, threadId: string) => {
    starts++;
    expect(cancelRunRequest(d.store, threadId)).toBe(true);
    closeRun(d.store, threadId);
  };
  for (let m = 2; m <= 600; m++) checkTasks(d.store, stopped, T0 + m * MIN);
  expect(starts).toBe(1);
  checkTasks(d.store, stopped, T0 + 1440 * MIN);
  expect(starts).toBe(2);
});

test("a task that ran while the clock was a year ahead goes on once the clock is right", () => {
  const ahead = T0 + 365 * 1440 * MIN;
  const d = desk({ dailyAtMin: 540, createdAt: T0 - 1440 * MIN, lastRunAt: ahead, retry: { runAt: ahead, count: 0, at: ahead + 2 * MIN } });
  expect(d.startsUntil(-60, 2 * 1440)).toEqual([0, 1440, 2 * 1440]);
});

test("a time a day ahead does not count as the next run once it is near", () => {
  const d = desk({ dailyAtMin: 660, createdAt: T0 - 1440 * MIN, lastRunAt: T0 + 1500 * MIN });
  expect(d.startsUntil(0, 1600)).toEqual([120, 1560]);
});
