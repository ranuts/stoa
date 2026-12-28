import { expect, test } from "nsh/test";
import { checkTasks, noteRunRequest, SCHEDULED_PROMPT_TIMEOUT_MS } from "./controllers/scheduler";
import type { ApprovalOutcome } from "./harness";
import { nextRetryAt, type TaskRecord } from "./schedule";
import { createAppStore } from "./store/useAppStore";
import type { ChatMessage } from "./types";

const MIN = 60_000;
const T0 = new Date(2027, 0, 4, 9, 0).getTime();

/** A desktop whose runs end at once in the way the test says. */
function desk(over: Partial<TaskRecord> = {}) {
  const store = createAppStore(false);
  store.scheduledTasks.set([
    { id: "t", title: "News", prompt: "Read the news", intervalMins: 1440, enabled: true, ...over },
  ]);
  const runs: string[] = [];
  const next: { reply: Partial<ChatMessage> } = { reply: { content: "Done" } };
  let seq = 0;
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

test("nothing starts while a reply is being written", () => {
  const d = desk();
  d.store.isGenerating.set(true);
  d.tick(0);
  expect(d.runs).toEqual([]);
});

test("a scheduled task waiting on approval yields after timeout once another scheduled task is due", () => {
  const d = desk({ id: "t1", threadId: "s-t1", lastRunAt: T0 });
  d.store.scheduledTasks.update((list) => [
    ...list,
    { id: "t2", title: "Digest", prompt: "Summarize PRs", intervalMins: 60, enabled: true },
  ]);
  const outcomes: ApprovalOutcome[] = [];
  d.store.isGenerating.set(true);
  d.store.generatingSessionId.set("s-t1");
  d.store.pendingApproval.set({
    id: "appr-1",
    req: {
      toolName: "run_shell",
      summary: "Run shell command",
      detail: "$ ls",
      riskLevel: "normal",
    },
    resolve: (o) => {
      outcomes.push(o);
      d.store.pendingApproval.set(null);
      d.store.isGenerating.set(false);
      d.store.generatingSessionId.set(null);
    },
  });

  // Before timeout elapses, the approval stays open for the user
  d.tick(0);
  d.tick(Math.floor(SCHEDULED_PROMPT_TIMEOUT_MS / MIN) - 1);
  expect(outcomes.length).toBe(0);

  // Once timeout is reached and t2 is due, t1's approval is safely denied so t2 can run next
  d.tick(Math.ceil(SCHEDULED_PROMPT_TIMEOUT_MS / MIN));
  expect(outcomes.length).toBe(1);
  expect(outcomes[0]?.decision).toBe("deny");

  d.tick(Math.ceil(SCHEDULED_PROMPT_TIMEOUT_MS / MIN) + 1);
  expect(d.runs.length).toBe(1);
});

test("an interactive user chat waiting on approval is never auto-denied by scheduled tasks", () => {
  const d = desk({ id: "t1", threadId: "s-t1", lastRunAt: T0 - 2000 * MIN });
  const outcomes: ApprovalOutcome[] = [];
  d.store.isGenerating.set(true);
  d.store.generatingSessionId.set("user-chat-1");
  d.store.pendingApproval.set({
    id: "appr-user",
    req: {
      toolName: "run_shell",
      summary: "Run shell command",
      detail: "$ ls",
      riskLevel: "normal",
    },
    resolve: (o) => outcomes.push(o),
  });

  d.tick(0);
  d.tick(30);
  expect(outcomes.length).toBe(0);
});
