import type { RemoteDesktopSnapshot } from "./gateway";
import { hasFailed } from "./task-state";
import type { Session, ToolCallRecord } from "./types";

/** Threads listed on a phone, the messages shown of one, and the text kept of a long part. */
const MAX_THREADS = 20;
const MAX_MESSAGES = 40;
const MAX_PART_CHARS = 2000;
const MAX_RESULT_CHARS = 800;
/** Threads whose messages keep being sent. Phones look at one each. */
const MAX_OPEN_THREADS = 6;

const clip = (text: string) =>
  text.length > MAX_PART_CHARS ? `${text.slice(0, MAX_PART_CHARS)}…` : text;

/** Shortens the values, so that what is left can still be parsed. */
function clipArgs(call: ToolCallRecord): string {
  if (call.args.length <= MAX_PART_CHARS) return call.args;
  try {
    const parsed: unknown = JSON.parse(call.args);
    return JSON.stringify(parsed, (_key, v: unknown) => (typeof v === "string" ? clip(v) : v));
  } catch {
    return clip(call.args);
  }
}

/** Puts a thread first among the ones sent in full. */
export function withOpenThread(ids: string[], id: string): string[] {
  return ids[0] === id ? ids : [id, ...ids.filter((x) => x !== id)].slice(0, MAX_OPEN_THREADS);
}

/** The threads a phone lists: the open ones with their messages, the others by title only. */
export function toRemoteSessions(
  sessions: Session[],
  openIds: ReadonlySet<string>,
): NonNullable<RemoteDesktopSnapshot["sessions"]> {
  const recent = [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const listed = recent.filter((s, i) => i < MAX_THREADS || openIds.has(s.id));
  return listed.map((s) => {
    const isSent = s.messagesLoaded !== false && (openIds.has(s.id) || s.messages.length === 0);
    return {
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt,
      loaded: isSent,
      ...(s.loadError ? { loadFailed: true } : {}),
      ...(hasFailed(s) ? { failed: true } : {}),
      messages: isSent
        ? s.messages.slice(-MAX_MESSAGES).map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            reasoning: m.reasoning ? clip(m.reasoning) : m.reasoning,
            modelName: m.modelName,
            metrics: m.metrics
              ? { predTps: m.metrics.predTps, wallMs: m.metrics.wallMs }
              : undefined,
            sources: m.sources?.slice(0, 6),
            toolCalls: m.toolCalls?.map((tc) => ({
              id: tc.id,
              name: tc.name,
              args: clipArgs(tc),
              result: tc.result?.slice(0, MAX_RESULT_CHARS),
            })),
            supplements: m.supplements?.map((s) => ({ id: s.id, text: clip(s.text) })),
            error: m.error,
            interrupted: m.interrupted,
          }))
        : [],
    };
  });
}
