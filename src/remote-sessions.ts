import type { RemoteDesktopSnapshot } from "./gateway";
import { messageWork } from "./message-work";
import { hasFailed } from "./task-state";
import type { ChatMessage, MessageWork, Session, ToolCallRecord } from "./types";

/** Threads listed on a phone, the messages shown of one, and the text kept of a long part. */
const MAX_THREADS = 20;
const MAX_MESSAGES = 40;
const MAX_PART_CHARS = 2000;
const MAX_RESULT_CHARS = 800;
/** Threads whose messages keep being sent. Phones look at one each. */
const MAX_OPEN_THREADS = 6;
/** Replies whose changes and pages are sent in full, and the text of each. They share the relay's limit with the threads. */
const MAX_OPEN_WORKS = 2;
const MAX_WORK_CHARS = 80_000;
/** The phone keeps what it received, so the computer stops sending it; shorter than a phone waits for an answer. */
export const OPEN_WORK_MS = 10_000;

/** A reply whose work a phone opened. */
export interface OpenWork {
  sessionId: string;
  messageId: string;
}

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

export function withOpenWork(open: OpenWork[], work: OpenWork): OpenWork[] {
  const others = open.filter((o) => o.sessionId !== work.sessionId || o.messageId !== work.messageId);
  return [work, ...others].slice(0, MAX_OPEN_WORKS);
}

/** Threads are sent again on every change, and a long diff takes a while to make. */
const works = new WeakMap<ChatMessage, MessageWork>();
function sentWork(m: ChatMessage): MessageWork {
  const known = works.get(m);
  if (known) return known;
  const work = messageWork(m, MAX_WORK_CHARS);
  works.set(m, work);
  return work;
}

/** The threads a phone lists: the open ones with their messages, the others by title only. */
export function toRemoteSessions(
  sessions: Session[],
  openIds: ReadonlySet<string>,
  openWorks: OpenWork[] = [],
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
            deliverables: m.deliverables,
            artifacts: m.artifacts?.map(({ id, title, lang, version }) => ({ id, title, lang, version })),
            work: openWorks.some((o) => o.sessionId === s.id && o.messageId === m.id) ? sentWork(m) : undefined,
            supplements: m.supplements?.map((s) => ({ id: s.id, text: clip(s.text) })),
            error: m.error,
            interrupted: m.interrupted,
          }))
        : [],
    };
  });
}
