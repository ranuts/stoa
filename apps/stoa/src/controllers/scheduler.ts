import { batch, cleanup, effect } from "nsh";
import {
  changedTask,
  isTaskDue,
  makesUpForCutOff,
  newTask,
  nextRetryAt,
  planAfterCutOff,
  planRetry,
  withoutPlannedRetry,
  withoutWrongTimes,
  type TaskDraft,
  type TaskRecord,
} from "../schedule";
import { makeSession, nextId, type AppStore } from "../store/useAppStore";
import { inFolder } from "./session-actions";
import { hasFailed, taskStateOf } from "../task-state";
import type { Session } from "../types";

const CHECK_EVERY_MS = 60_000;
/** How long an unattended scheduled task may hold an approval/question before yielding to another due task. */
export const SCHEDULED_PROMPT_TIMEOUT_MS = 5 * 60_000;
/** Hard cap for a single unattended scheduled task holding an approval/question/web-setup with nothing else queued. */
export const SCHEDULED_SINGLE_PROMPT_TIMEOUT_MS = 15 * 60_000;

type SendPrompt = (prompt: string, sessionId: string) => unknown;

/** Since when each request of a scheduled run has been open. */
const openSince = new WeakMap<AppStore, Map<string, number>>();

/** True when `sessionId` currently holds an automated scheduled run (not an interactive user chat in that thread). */
function isUnattendedScheduledRun(store: AppStore, sessionId: string): boolean {
  const task = store.scheduledTasks().find((t) => t.threadId === sessionId);
  if (!task) return false;
  if (task.openRun === launchOf(store)) return true;
  const thread = store.sessions().find((s) => s.id === sessionId);
  if (!thread || thread.messagesLoaded === false) return true;
  const asked = thread.messages.findLast((m) => m.role === "user");
  return asked === undefined || asked.id === task.runMessageId || asked.content === task.prompt;
}

/**
 * A run that waits for an answer keeps its folder and its place, so another task can wait for it for
 * ever while nobody is there. Never touches what a conversation of the user's asks.
 */
function releaseStalledRuns(store: AppStore, now: number): void {
  const taskThreads = new Set(store.scheduledTasks().map((task) => task.threadId));
  const approvals = store.approvals().filter((ask) => isUnattendedScheduledRun(store, ask.sessionId));
  const questions = store.questions().filter((ask) => isUnattendedScheduledRun(store, ask.sessionId));
  const webSetups = store.webSetups().filter((ask) => isUnattendedScheduledRun(store, ask.sessionId));
  const webKey = (ask: { sessionId: string; query: string }) => `web:${ask.sessionId}:${ask.query}`;
  const before = openSince.get(store);
  const since = new Map<string, number>([
    ...approvals.map(({ id }): [string, number] => [id, before?.get(id) ?? now]),
    ...questions.map(({ id }): [string, number] => [id, before?.get(id) ?? now]),
    ...webSetups.map((ask): [string, number] => [webKey(ask), before?.get(webKey(ask)) ?? now]),
  ]);
  openSince.set(store, since);
  const isStalled = (key: string, sessionId: string) => {
    const elapsed = now - (since.get(key) ?? now);
    if (elapsed >= SCHEDULED_SINGLE_PROMPT_TIMEOUT_MS) return true;
    return (
      elapsed >= SCHEDULED_PROMPT_TIMEOUT_MS &&
      store.queued().some((q) => q.sessionId !== sessionId && taskThreads.has(q.sessionId))
    );
  };
  for (const ask of approvals.filter((a) => isStalled(a.id, a.sessionId))) {
    ask.resolve({
      decision: "deny",
      feedback: "Timed out waiting for approval during unattended scheduled task.",
    });
  }
  for (const ask of questions.filter((q) => isStalled(q.id, q.sessionId))) {
    ask.resolve("No answer received during unattended scheduled task.");
  }
  for (const ask of webSetups.filter((w) => isStalled(webKey(w), w.sessionId))) {
    ask.resolve("local-only");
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

export function addTask(store: AppStore, draft: TaskDraft, now = Date.now()): TaskRecord {
  const task = newTask(draft, nextId("task"), now);
  store.scheduledTasks.update((list) => [task, ...list]);
  return task;
}

/** Changes a task, and the folder of the thread it runs in. */
export function editTask(store: AppStore, id: string, draft: TaskDraft, now = Date.now()): TaskRecord | null {
  const task = store.scheduledTasks().find((t) => t.id === id);
  if (!task) return null;
  const next = changedTask(task, draft, now);
  batch(() => {
    updateTask(store, id, () => next);
    if (next.workspaceDir === task.workspaceDir) return;
    store.sessions.update((list) =>
      list.map((s) => (s.id === task.threadId ? inFolder(s, next.workspaceDir) : s)),
    );
  });
  return next;
}

/** Tells the runs of this launch from those the app was closed during. */
const launches = new WeakMap<AppStore, string>();
function launchOf(store: AppStore): string {
  const known = launches.get(store);
  if (known) return known;
  const id = crypto.randomUUID();
  launches.set(store, id);
  return id;
}

/** The run in this thread has ended, or was stopped by the user. */
export function closeRun(store: AppStore, threadId: string): void {
  if (!store.scheduledTasks().some((t) => t.threadId === threadId && t.openRun)) return;
  store.scheduledTasks.update((list) =>
    list.map((t) => (t.threadId === threadId && t.openRun ? { ...t, openRun: undefined } : t)),
  );
}

/** Whether nothing was asked in the thread since the run. One that had not begun has its words, but another id. */
function isLastRequest(task: TaskRecord, thread: Session): boolean {
  if (thread.messagesLoaded === false) return true;
  const asked = thread.messages.findLast((m) => m.role === "user");
  return asked !== undefined && (asked.id === task.runMessageId || asked.content === task.prompt);
}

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

/** Whether the next request in the thread is a run that nobody may be watching. */
export const isRunStarting = (threadId: string): boolean => startingRuns.has(threadId);

/** What the user types there first is not that run: it never got as far as the thread. */
export const forgetRunRequest = (threadId: string): boolean => startingRuns.delete(threadId);

/** The user stopped a run before it was in the thread. The failed one before it is not tried again either. */
export function cancelRunRequest(store: AppStore, threadId: string): boolean {
  if (!startingRuns.delete(threadId)) return false;
  store.scheduledTasks.update((list) =>
    list.map((t) => (t.threadId === threadId ? { ...t, runMessageId: undefined, retry: undefined } : t)),
  );
  return true;
}

/** Runs a task now, in its own thread, and returns the thread's id. */
export function runTask(store: AppStore, task: TaskRecord, sendPrompt: SendPrompt, now = Date.now()): string {
  let threadId = threadOf(store, task)?.id;
  batch(() => {
    if (!threadId) {
      const session = { ...makeSession(task.title), workspaceDir: task.workspaceDir };
      threadId = session.id;
      store.sessions.set([session, ...store.sessions()]);
    }
    updateTask(store, task.id, (t) => ({ ...t, threadId, lastRunAt: now, retry: undefined, openRun: launchOf(store) }));
  });
  const id = threadId ?? "";
  startingRuns.set(id, "new");
  sendPrompt(task.prompt, id);
  return id;
}

/** Notes failed runs, then starts the first task that is due, or a planned retry when none is. */
export function checkTasks(store: AppStore, sendPrompt: SendPrompt, now: number): void {
  releaseStalledRuns(store, now);
  const tasks = store.scheduledTasks().map((task) => withoutWrongTimes(task, now));
  if (tasks.some((task, i) => task !== store.scheduledTasks()[i])) store.scheduledTasks.set(tasks);
  for (const task of store.scheduledTasks()) {
    const thread = threadOf(store, task);
    if (thread && taskStateOf(thread.id, store.taskActivity()) !== "done") continue;
    if (task.openRun) {
      const isMissing = task.enabled && task.openRun !== launchOf(store) && thread && isLastRequest(task, thread);
      updateTask(store, task.id, (t) => ({ ...(isMissing ? planAfterCutOff(t, now) : t), openRun: undefined }));
      if (isMissing) continue;
    }
    if (!task.enabled) continue;
    // Its reply looks like one the user stopped
    if (thread && makesUpForCutOff(task) && isLastRequest(task, thread)) continue;
    const isPlanned = nextRetryAt(task) !== null;
    const failed = Boolean(thread && hasFailedRun(task, thread));
    // It may have done part of the task before it declined the rest
    const isRefused = failed && thread?.messages.at(-1)?.refused;
    if (failed && !isPlanned && !isRefused) updateTask(store, task.id, (t) => planRetry(t, now));
    // Stopped, answered or deleted by the user in the meantime
    if (!failed && isPlanned) updateTask(store, task.id, withoutPlannedRetry);
  }
  // All runs of a task share a thread, so the next one waits for the last
  const isFree = ({ threadId }: TaskRecord) => !threadId || taskStateOf(threadId, store.taskActivity()) === "done";
  const due = store.scheduledTasks().find((task) => isTaskDue(task, now) && isFree(task));
  if (due) {
    runTask(store, due, sendPrompt, now);
    return;
  }
  const again = store.scheduledTasks().find((task) => (nextRetryAt(task) ?? Infinity) <= now && isFree(task));
  if (!again?.threadId) return;
  updateTask(store, again.id, (t) => ({ ...withoutPlannedRetry(t), openRun: launchOf(store) }));
  startingRuns.set(again.threadId, "retry");
  sendPrompt(again.prompt, again.threadId);
}

/** Whether the newest request in the thread was sent by a scheduled task. */
export function isScheduledRun(store: AppStore, threadId: string): boolean {
  const asked = store.sessions().find((s) => s.id === threadId)?.messages.findLast((m) => m.role === "user")?.id;
  return Boolean(asked) && store.scheduledTasks().some((t) => t.threadId === threadId && t.runMessageId === asked);
}

/** Starts each scheduled task when it is due. */
export function runScheduler(store: AppStore, sendPrompt: SendPrompt): void {
  effect(() => {
    const id = setInterval(() => checkTasks(store, sendPrompt, Date.now()), CHECK_EVERY_MS);
    cleanup(() => clearInterval(id));
  });
}
