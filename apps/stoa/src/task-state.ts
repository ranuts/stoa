import type { ChatMessage, FileEdit, MessageVersion, Session, ToolCallRecord } from "./types";

/** What an item is doing, from the user's point of view. */
export type TaskState = "waiting" | "running" | "queued" | "done";

/** Whether the newest reply ended in an error. */
export function hasFailed(s: Session): boolean {
  if (s.messagesLoaded === false) return Boolean(s.failed);
  return Boolean(s.messages[s.messages.length - 1]?.error);
}

export interface TaskActivity {
  runningIds: readonly string[];
  /** Those that wait for an approval or an answer. */
  needsUserIds: readonly string[];
  queuedIds: readonly string[];
}

export function taskStateOf(id: string, activity: TaskActivity): TaskState {
  if (activity.needsUserIds.includes(id)) return "waiting";
  if (activity.runningIds.includes(id)) return "running";
  return activity.queuedIds.includes(id) ? "queued" : "done";
}

export interface TaskGroups {
  waiting: Session[];
  active: Session[];
  failed: Session[];
  done: Session[];
}

/** Splits items by what the user has to do about them. Blank ones are not items yet. */
export function groupTasks(sessions: Session[], activity: TaskActivity): TaskGroups {
  const groups: TaskGroups = { waiting: [], active: [], failed: [], done: [] };
  for (const s of sessions) {
    const state = taskStateOf(s.id, activity);
    const isBlank = s.messagesLoaded !== false && s.messages.length === 0;
    if (state === "waiting") groups.waiting.push(s);
    else if (state === "running") groups.active.unshift(s);
    else if (state === "queued") groups.active.push(s);
    else if (hasFailed(s)) groups.failed.push(s);
    else if (!isBlank) groups.done.push(s);
  }
  const byRecency = (a: Session, b: Session) =>
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  groups.failed.sort(byRecency);
  groups.done.sort(byRecency);
  return groups;
}

export interface WorkspaceSessionGroup {
  key: string;
  label: string;
  workspaceDir: string;
  sessions: Session[];
}

/**
 * Groups completed/recent sessions by their bound workspace folder (Claude Projects /
 * Ait Workspaces pattern). Most recently active workspaces appear first; unbound
 * general chats collect at the end under `key === "__general__"`.
 */
export function groupSessionsByWorkspace(
  sessions: Session[],
  generalLabel: string,
): WorkspaceSessionGroup[] {
  const byKey = new Map<string, WorkspaceSessionGroup>();
  for (const s of sessions) {
    const dir = (s.workspaceDir ?? "").trim();
    const key = dir || "__general__";
    let group = byKey.get(key);
    if (!group) {
      const label = dir ? (dir.split(/[/\\]/).filter(Boolean).pop() ?? dir) : generalLabel;
      group = { key, label, workspaceDir: dir, sessions: [] };
      byKey.set(key, group);
    }
    group.sessions.push(s);
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.key === "__general__" && b.key !== "__general__") return 1;
    if (b.key === "__general__" && a.key !== "__general__") return -1;
    const aMax = Math.max(...a.sessions.map((s) => s.updatedAt ?? 0));
    const bMax = Math.max(...b.sessions.map((s) => s.updatedAt ?? 0));
    return bMax - aMax;
  });
}

export interface TaskTurn {
  /** Stable while the turn grows: the id of the message that opened it. */
  id: string;
  user: ChatMessage | null;
  reply: ChatMessage | null;
}

/** Pairs every request with the reply that followed it. */
export function toTurns(messages: ChatMessage[]): TaskTurn[] {
  const turns: TaskTurn[] = [];
  for (const m of messages) {
    const last = turns[turns.length - 1];
    if (m.role === "user") turns.push({ id: m.id, user: m, reply: null });
    else if (m.role === "assistant") {
      if (last && !last.reply) turns[turns.length - 1] = { ...last, reply: m };
      else turns.push({ id: m.id, user: null, reply: m });
    }
  }
  return turns;
}

/** The whole request where the stored title is only its beginning; a title the user chose stays. */
export function taskHeading(session: Session): string {
  const first = session.messages.find((m) => m.role === "user")?.content.trim() ?? "";
  const cut = session.title.endsWith("…") ? session.title.slice(0, -1) : session.title;
  return first && first.length <= 160 && first.startsWith(cut) ? first : session.title || first.slice(0, 32);
}

export interface ChangedFile {
  path: string;
  /** Oldest first; undoing them from the end restores the file. */
  writes: ToolCallRecord[];
}

const FAILED_WRITE = /^(?:Error|Blocked|User denied)/;
/** The steps with which Claude Code writes files. */
const CLI_WRITES: ReadonlySet<string> = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

const isOwnWrite = (call: ToolCallRecord) => call.name === "write_text_file" || call.name === "edit_file";

/** The files a reply wrote, each with every write made to it. */
export function changedFiles(reply: Pick<ChatMessage, "toolCalls"> | null): ChangedFile[] {
  const byPath = new Map<string, ToolCallRecord[]>();
  for (const call of reply?.toolCalls ?? []) {
    // First, because looking for a failure reads the whole result
    if (!isWriteStep(call)) continue;
    if (call.status === "error" || FAILED_WRITE.test(call.result ?? "")) continue;
    // Stopped halfway, a step may not have written anything
    if (call.status === "running") continue;
    const edits = fileEdits(call);
    for (const path of new Set(edits.map((e) => e.path))) {
      const write = call.edits ? { ...call, edits: edits.filter((e) => e.path === path) } : call;
      byPath.set(path, [...(byPath.get(path) ?? []), write]);
    }
  }
  return [...byPath].map(([path, writes]) => ({ path, writes }));
}

/** Whether a step writes files, without reading what it wrote. */
export const isWriteStep = (call: ToolCallRecord) =>
  call.edits !== undefined || isOwnWrite(call) || CLI_WRITES.has(call.name);

/** What a step wrote into files; nothing for a step that writes none. */
export function fileEdits(call: ToolCallRecord): FileEdit[] {
  if (call.edits) return call.edits;
  if (!isWriteStep(call)) return [];
  try {
    const args = JSON.parse(call.args || "{}") as Record<string, unknown>;
    const text = (from: Record<string, unknown>, ...keys: string[]) =>
      String(keys.map((key) => from[key]).find((value) => typeof value === "string") ?? "");
    const path = text(args, "path", "file_path", "notebook_path").trim();
    if (!path) return [];
    const parts = Array.isArray(args.edits) ? (args.edits as Array<Record<string, unknown>>) : [args];
    return parts.map((part) => ({
      path,
      before: text(part, "old_str", "old_string"),
      after: call.name === "edit_file" ? text(part, "new_str") : text(part, "new_string", "content", "new_source"),
    }));
  } catch {
    return [];
  }
}

/** The newest reply of a model. A phone's refused prompt leaves an answer without one, even below a running reply. */
export function lastReply(thread: Session | undefined): ChatMessage | undefined {
  return thread?.messages.findLast((m) => m.role === "assistant" && m.modelName !== undefined);
}

/** Notes in a try of a reply that a step was undone, and which of its files are back as they were. */
function markUndone<T extends MessageVersion>(v: T, toolCallId: string): T {
  if (!v.toolCalls?.some((call) => call.id === toolCallId)) return v;
  const toolCalls = v.toolCalls.map((call) => (call.id === toolCallId ? { ...call, undone: true } : call));
  const files = changedFiles({ toolCalls });
  const deliverables = v.deliverables?.map((d) => {
    const file = files.find((f) => f.writes.some((w) => w.id === d.toolCallId));
    return file?.writes.every((w) => w.undone) ? { ...d, undone: true } : d;
  });
  return { ...v, toolCalls, deliverables };
}

/** Notes an undone step in a reply and its other tries. The same message when it has no such step. */
export function withUndoneStep(m: ChatMessage, toolCallId: string): ChatMessage {
  const shown = markUndone(m, toolCallId);
  const versions = m.versions?.map((v) => markUndone(v, toolCallId));
  if (!versions?.some((v, i) => v !== m.versions?.[i])) return shown;
  return { ...shown, versions };
}

/** The steps or files a running reply hands over, with what was undone in the meantime. */
export function keepUndone<T extends { undone?: boolean }>(next: T[], shown: T[] | undefined, idOf: (item: T) => string): T[] {
  const undone = new Set(shown?.filter((item) => item.undone).map(idOf));
  return undone.size === 0 ? next : next.map((item) => (undone.has(idOf(item)) ? { ...item, undone: true } : item));
}
