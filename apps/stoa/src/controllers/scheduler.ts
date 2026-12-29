import { batch, cleanup, effect } from "nsh";
import { isTaskDue, nextRetryAt, planRetry, withoutPlannedRetry, type TaskRecord } from "../schedule";
import { makeSession, type AppStore } from "../store/useAppStore";
import { hasFailed, taskStateOf } from "../task-state";
import type { Session } from "../types";

const CHECK_EVERY_MS = 60_000;
/** How long an unattended scheduled task may hold an approval/question before yielding to another due task. */
export const SCHEDULED_PROMPT_TIMEOUT_MS = 5 * 60_000;

type SendPrompt = (prompt: string, sessionId: string) => unknown;

const waitingPromptByStore = new WeakMap<AppStore, { key: string; at: number }>();

function hasAnotherScheduledTaskDue(store: AppStore, now: number, excludeThreadId: string | null): boolean {
  return store.scheduledTasks().some((task) => {
    if (!task.enabled || (excludeThreadId && task.threadId === excludeThreadId)) return false;
    return isTaskDue(task, now) || (nextRetryAt(task) ?? Infinity) <= now;
  });
}

/**
 * Prevents an unattended scheduled task waiting on approval or a question from starving
 * later scheduled tasks indefinitely. Never interrupts interactive user chats or tasks
 * when nothing else is due.
 */
function releaseStalledScheduledPrompt(store: AppStore, now: number): void {
  const genId = store.generatingSessionId();
  const approval = store.pendingApproval();
  const question = store.pendingAskUser();
  const promptKey = approval ? `a:${approval.id}` : question ? `q:${question.id}` : null;
  const isScheduledRun = Boolean(genId && store.scheduledTasks().some((t) => t.threadId === genId));
  if (!isScheduledRun || !promptKey) {
    waitingPromptByStore.delete(store);
    return;
  }
  const fullKey = `${genId}:${promptKey}`;
  const prev = waitingPromptByStore.get(store);
  if (!prev || prev.key !== fullKey) {
    waitingPromptByStore.set(store, { key: fullKey, at: now });
    return;
  }
  if (now - prev.at < SCHEDULED_PROMPT_TIMEOUT_MS) return;
  if (!hasAnotherScheduledTaskDue(store, now, genId)) return;
  waitingPromptByStore.delete(store);
  if (approval) {
    approval.resolve({
      decision: "deny",
      feedback: "Timed out waiting for approval while another scheduled task was due.",
    });
  } else if (question) {
    question.resolve("No answer received before the next scheduled task.");
  }
}

/** The thread of a task. One that cannot be read any more is replaced, or the task would never run again. */
const threadOf = (store: AppStore, task: TaskRecord): Session | undefined =>
  store.sessions().find((s) => s.id === task.threadId && !s.loadError);

/** Whether the newest reply is a failed run of the task, and not of something the user asked there. */
function hasFailedRun(task: TaskRecord, thread: Session): boolean {
  if (!hasFailed(thread)) return false;
  if (thread.messagesLoaded === false) return nextRetryAt(task) !== null;
  return thread.messages.findLast((m) => m.role === "user")?.id === task.runMessageId;
}

const updateTask = (store: AppStore, id: string, fn: (task: TaskRecord) => TaskRecord) =>
  store.scheduledTasks.update((list) => list.map((task) => (task.id === id ? fn(task) : task)));

/** Threads whose next request comes from the scheduler. A command changes its text on the way. */
const startingRuns = new Map<string, "new" | "retry">();

/**
 * Notes the request of a run once it is in the thread. Returns whether it is a run of its own, not
 * another try of the last one: all runs share a thread, which would otherwise be sent whole every time.
 */
export function noteRunRequest(store: AppStore, threadId: string, messageId: string): boolean {
  const run = startingRuns.get(threadId);
  if (!run) return false;
  startingRuns.delete(threadId);
  store.scheduledTasks.update((list) =>
    list.map((task) => (task.threadId === threadId ? { ...task, runMessageId: messageId } : task)),
  );
  return run === "new";
}

/** What the user types there first is not that run: it never got as far as the thread. */
export const forgetRunRequest = (threadId: string): boolean => startingRuns.delete(threadId);

/** Runs a task now, in its own thread, and returns the thread's id. */
export function runTask(store: AppStore, task: TaskRecord, sendPrompt: SendPrompt, now = Date.now()): string {
  let threadId = threadOf(store, task)?.id;
  batch(() => {
    if (!threadId) {
      const session = { ...makeSession(task.title), workspaceDir: task.workspaceDir };
      threadId = session.id;
      store.sessions.set([session, ...store.sessions()]);
    }
    updateTask(store, task.id, (t) => ({ ...t, threadId, lastRunAt: now, retry: undefined }));
  });
  const id = threadId ?? "";
  startingRuns.set(id, "new");
  sendPrompt(task.prompt, id);
  return id;
}

/** Notes failed runs, then starts the first task that is due, or a planned retry when none is. */
export function checkTasks(store: AppStore, sendPrompt: SendPrompt, now: number): void {
  if (store.isGenerating() || store.startingSessionId()) {
    releaseStalledScheduledPrompt(store, now);
    return;
  }
  waitingPromptByStore.delete(store);
  for (const task of store.scheduledTasks()) {
    const thread = threadOf(store, task);
    if (!task.enabled || (thread && taskStateOf(thread.id, store.taskActivity()) !== "done")) continue;
    const isPlanned = nextRetryAt(task) !== null;
    const failed = Boolean(thread && hasFailedRun(task, thread));
    if (failed && !isPlanned) updateTask(store, task.id, (t) => planRetry(t, now));
    // Stopped, answered or deleted by the user in the meantime
    if (!failed && isPlanned) updateTask(store, task.id, withoutPlannedRetry);
  }
  const due = store.scheduledTasks().find((task) => isTaskDue(task, now));
  if (due) {
    runTask(store, due, sendPrompt, now);
    return;
  }
  const again = store.scheduledTasks().find((task) => (nextRetryAt(task) ?? Infinity) <= now);
  if (!again?.threadId) return;
  updateTask(store, again.id, withoutPlannedRetry);
  startingRuns.set(again.threadId, "retry");
  sendPrompt(again.prompt, again.threadId);
}

/** Whether the newest request in the thread was sent by a scheduled task. */
export function isScheduledRun(store: AppStore, threadId: string): boolean {
  const asked = store.sessions().find((s) => s.id === threadId)?.messages.findLast((m) => m.role === "user")?.id;
  return Boolean(asked) && store.scheduledTasks().some((t) => t.threadId === threadId && t.runMessageId === asked);
}

/** Starts each scheduled task when it is due, once the desktop is idle. */
export function runScheduler(store: AppStore, sendPrompt: SendPrompt): void {
  effect(() => {
    const id = setInterval(() => checkTasks(store, sendPrompt, Date.now()), CHECK_EVERY_MS);
    cleanup(() => clearInterval(id));
  });
}
