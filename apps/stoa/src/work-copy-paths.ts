import { changedFiles } from "./task-state";
import type { ChatMessage, MessageVersion, WorkCopy } from "./types";

/** Replaces a folder in every text of a value, such as the steps of a reply. */
export function withFolder<T>(value: T, from: string, to: string): T {
  if (typeof value === "string") return value.replaceAll(from, to) as T;
  if (Array.isArray(value)) return value.map((item) => withFolder(item, from, to)) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withFolder(item, from, to)])) as T;
}

/** The backups of these steps belong to the files in the copy, so a branch may not use them. */
function withOwnSteps<T extends MessageVersion>(v: T): T {
  const own = (id: string) => `${id}-branch`;
  return {
    ...v,
    toolCalls: v.toolCalls?.map((call) => ({ ...call, id: own(call.id) })),
    deliverables: v.deliverables?.map((d) => ({ ...d, toolCallId: own(d.toolCallId) })),
  };
}

/** A message of a conversation that no longer works in the copy, whose changes did not come along. */
export function leaveCopy(m: ChatMessage, copy: WorkCopy, why: "discarded" | "original"): ChatMessage {
  // A path within the folder does not tell which of the two it was in
  const isFromCopy = (v: MessageVersion) => copy.since !== undefined && (v.startedAt ?? 0) >= copy.since;
  const mark = <T extends MessageVersion>(v: T): T => {
    const isLeft = changedFiles(v).some(({ path }) =>
      /^(?:[/~\\]|[A-Za-z]:)/.test(path) ? path.startsWith(`${copy.root}/`) : isFromCopy(v),
    );
    if (!isLeft || v.filesElsewhere) return v;
    return { ...(why === "original" ? withOwnSteps(v) : v), filesElsewhere: why };
  };
  return withFolder({ ...mark(m), versions: m.versions?.map(mark) }, copy.root, copy.repo);
}
