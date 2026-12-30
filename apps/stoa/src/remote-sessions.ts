import type { RemoteDesktopSnapshot } from "./gateway";
import { isBackupLoading } from "./harness/hitl";
import { messageWork } from "./message-work";
import { hasFailed } from "./task-state";
import type { RemoteWorkCopy, TerminalSessionList } from "@stoa/core/protocol";
import type { ChatMessage, MessageWork, Session, ToolCallRecord, WorkCopy } from "./types";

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
/** What one message may take of a state, in bytes, and its text once it takes more. */
const MAX_MESSAGE_BYTES = 300_000;
const MAX_IMAGE_MESSAGE_BYTES = 480_000;
const MAX_TEXT_BYTES = 200_000;
const MAX_SHORT_TOOLS = 100;
const MAX_PATH_CHARS = 1000;
const MAX_COPY_NAMES = 20;
const MAX_REPORT_CHARS = 1000;
/** The parts of a state's bytes that the threads get, and that the thread read last gets of those while others are open. */
const SESSIONS_SHARE = 0.75;
const FIRST_THREAD_SHARE = 0.75;
/** The phone keeps what it received, so the computer stops sending it; shorter than a phone waits for an answer. */
export const OPEN_WORK_MS = 10_000;

/** A reply whose work a phone opened. */
export interface OpenWork {
  sessionId: string;
  messageId: string;
}

type WireSession = NonNullable<RemoteDesktopSnapshot["sessions"]>[number];
/** `truncated`: the reply reached its length limit. A phone or computer from before it was sent ignores it or leaves it out. */
type WireMessage = WireSession["messages"][number];

const clip = (text: string, max = MAX_PART_CHARS) => (text.length > max ? `${text.slice(0, max)}…` : text);

const encoder = new TextEncoder();
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** The bytes of JSON that fit into an encrypted message of this many characters: base64 makes 4 of 3. */
const plainBytes = (messageChars: number) => Math.floor(((messageChars - 1024) * 3) / 4);

/** The longest start, or end, of a text that takes no more than so many bytes in JSON. */
function clipToBytes(text: string, maxBytes: number, keepEnd = false): string {
  if (text.length * 6 <= maxBytes) return text;
  let kept = text;
  for (let bytes = jsonBytes(kept); bytes > maxBytes && kept; bytes = jsonBytes(kept)) {
    const chars = Math.floor(Math.min(kept.length * 0.95, (kept.length * maxBytes) / bytes));
    kept = keepEnd ? kept.slice(kept.length - chars) : kept.slice(0, chars);
  }
  return kept;
}

/** Shortens the values, so that what is left can still be parsed. */
function clipArgs(call: ToolCallRecord, max: number): string {
  if (call.args.length <= max) return call.args;
  try {
    const parsed: unknown = JSON.parse(call.args);
    const short = JSON.stringify(parsed, (_key, v: unknown) => (typeof v === "string" ? clip(v, max) : v));
    // Many small values, which no shorter value helps
    return short.length > max * 4 ? clip(call.args, max) : short;
  } catch {
    return clip(call.args, max);
  }
}

/** Puts a thread first among the ones sent in full. */
export function withOpenThread(ids: string[], id: string): string[] {
  return ids[0] === id ? ids : [id, ...ids.filter((x) => x !== id)].slice(0, MAX_OPEN_THREADS);
}

/** Running threads are kept as well, behind the one a phone looks at. */
export function withRunningThreads(ids: string[], running: readonly string[]): string[] {
  const missing = running.filter((id) => !ids.includes(id));
  return missing.length === 0 ? ids : [...ids.slice(0, MAX_OPEN_THREADS - missing.length), ...missing];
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
  // Only the diff of a rewritten file is made with its backup
  if (!m.toolCalls?.some((c) => c.name === "write_text_file" && isBackupLoading(c.id))) works.set(m, work);
  return work;
}

function wireImages(
  images: ChatMessage["images"],
  maxTotalChars: number,
): ChatMessage["images"] {
  if (!images || images.length === 0) return undefined;
  const out: NonNullable<ChatMessage["images"]> = [];
  let used = 0;
  for (const img of images.slice(0, 4)) {
    const len = img.dataUrl.length;
    if (len <= 0 || used + len > maxTotalChars) continue;
    used += len;
    out.push({
      id: img.id,
      dataUrl: img.dataUrl,
      mimeType: img.mimeType,
      name: img.name || "image",
    });
  }
  return out.length > 0 ? out : undefined;
}

function toWire(m: ChatMessage): WireMessage {
  const images = wireImages(m.images, 420_000);
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    ...(images ? { images } : {}),
    reasoning: m.reasoning ? clip(m.reasoning) : m.reasoning,
    modelName: m.modelName,
    metrics: m.metrics
      ? { predTps: m.metrics.predTps, wallMs: m.metrics.wallMs, turnMs: m.metrics.turnMs }
      : undefined,
    startedAt: m.startedAt,
    sources: m.sources?.slice(0, 6),
    toolCalls: m.toolCalls?.map((tc) => ({
      id: tc.id,
      name: tc.name,
      args: clipArgs(tc, MAX_PART_CHARS),
      result: tc.result?.slice(0, MAX_RESULT_CHARS),
      status: tc.status,
    })),
    deliverables: m.deliverables,
    artifacts: m.artifacts?.map(({ id, title, lang, version }) => ({ id, title, lang, version })),
    supplements: m.supplements?.map((s) => ({ id: s.id, text: clip(s.text) })),
    error: m.error,
    interrupted: m.interrupted,
    truncated: m.truncated,
    filesElsewhere: m.filesElsewhere,
  };
}

/** The start of the text and as much of every step as names it. */
function toShortWire(m: ChatMessage): WireMessage {
  const content = clipToBytes(m.content, MAX_TEXT_BYTES);
  const images = wireImages(m.images, 240_000);
  const isMissing =
    content.length < m.content.length ||
    (m.images?.length ?? 0) > (images?.length ?? 0) ||
    (m.toolCalls?.length ?? 0) > MAX_SHORT_TOOLS ||
    (m.deliverables?.length ?? 0) > MAX_SHORT_TOOLS;
  return {
    ...toWire(m),
    content,
    images,
    reasoning: undefined,
    sources: undefined,
    supplements: m.supplements?.slice(-10).map((s) => ({ id: s.id, text: clip(s.text, 200) })),
    toolCalls: m.toolCalls?.slice(-MAX_SHORT_TOOLS).map((tc) => ({
      id: tc.id,
      name: tc.name,
      args: clipArgs(tc, 200),
      result: tc.result?.slice(0, 100),
      status: tc.status,
    })),
    deliverables: m.deliverables?.slice(-MAX_SHORT_TOOLS),
    artifacts: m.artifacts
      ?.slice(-10)
      .map(({ id, title, lang, version }) => ({ id, title: clip(title, 200), lang, version })),
    error: m.error ? clip(m.error) : m.error,
    ...(isMissing ? { shortened: true } : {}),
  };
}

/** Names enough to know what it is about; the rest is at the computer. */
const sentCopy = ({ changed, conflicts, unmarked, ignored }: WorkCopy): RemoteWorkCopy => ({
  changed,
  conflicts: conflicts?.slice(0, MAX_COPY_NAMES).map((f) => clip(f, 200)),
  unmarked: unmarked?.slice(0, MAX_COPY_NAMES).map((f) => clip(f, 200)),
  ignored: ignored?.slice(0, MAX_COPY_NAMES).map((f) => clip(f, 200)),
});

interface Sized<T> {
  value: T;
  bytes: number;
}
const sized = <T>(value: T): Sized<T> => ({ value, bytes: jsonBytes(value) });

/** Measuring takes a while, and threads are sent again on every change. */
const wireMessages = new WeakMap<ChatMessage, Sized<WireMessage>>();
function sentMessage(m: ChatMessage): Sized<WireMessage> {
  const known = wireMessages.get(m);
  if (known) return known;
  const whole = sized(toWire(m));
  const maxBytes = m.images?.length ? MAX_IMAGE_MESSAGE_BYTES : MAX_MESSAGE_BYTES;
  const sent = whole.bytes <= maxBytes ? whole : sized(toShortWire(m));
  wireMessages.set(m, sent);
  return sent;
}

/** The text alone, for a message that does not fit in any other way. */
function onlyText(m: ChatMessage, room: number): Sized<WireMessage> {
  const { id, role, interrupted, truncated } = m;
  const content = clipToBytes(m.content, Math.max(0, room - 500));
  return sized({ id, role, content, interrupted, truncated, shortened: true });
}

interface FilledThread {
  messages: WireMessage[];
  bytes: number;
  /** A message was left out or shortened that would have been sent whole with more room. */
  isCut: boolean;
}

/**
 * What fits of a thread: the work a phone opened and the replies it belongs to, since the phone waits
 * for them, then the newest messages, and always at least part of the last one.
 */
function fillThread(session: Session, openWorks: OpenWork[], room: number): FilledThread {
  const opened = openWorks.flatMap((o) =>
    o.sessionId === session.id ? session.messages.filter((m) => m.id === o.messageId) : [],
  );
  const works = new Map<string, MessageWork>();
  const taken = new Map<string, WireMessage>();
  let left = room;
  let isCut = false;
  const take = (m: ChatMessage, max: number) => {
    const whole = sentMessage(m);
    const fits = whole.bytes < max;
    const next = fits ? whole : onlyText(m, max);
    if (!fits) isCut = true;
    taken.set(m.id, next.value);
    left -= next.bytes + 1;
  };
  for (const m of opened) {
    let work = sized(sentWork(m));
    if (work.bytes > left / 2) work = sized(messageWork(m, Math.floor(left / 14)));
    if (work.bytes > left / 2) continue;
    works.set(m.id, work.value);
    left -= work.bytes + 10;
  }
  for (const m of opened) take(m, left / 2);
  const last = session.messages.at(-1);
  for (const m of session.messages.slice(-MAX_MESSAGES).reverse()) {
    if (taken.has(m.id)) continue;
    if (m !== last && sentMessage(m).bytes >= left) {
      isCut = true;
      break;
    }
    take(m, left);
  }
  const messages = session.messages.flatMap((m) => {
    const sent = taken.get(m.id);
    const work = works.get(m.id);
    return sent ? [work ? { ...sent, work } : sent] : [];
  });
  return { messages, bytes: room - left, isCut };
}

/**
 * The threads a phone lists, all of them together short enough for one encrypted message of
 * `messageChars`. `openIds` are the open threads, the one read last first: it gets most of the room, the
 * next one its newest messages in what is left, and the others are sent whole or by title only. A
 * phone asks again for a thread that came without its messages or was cut, which makes it the first.
 */
export function toRemoteSessions(
  sessions: Session[],
  openIds: readonly string[],
  openWorks: OpenWork[],
  messageChars: number,
): WireSession[] {
  const recent = [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const listed = recent
    .filter((s, i) => i < MAX_THREADS || openIds.includes(s.id))
    .map((s): { session: Session; sent: WireSession } => ({
      session: s,
      sent: {
        id: s.id,
        title: clip(s.title, 200),
        updatedAt: s.updatedAt,
        loaded: s.messagesLoaded !== false && s.messages.length === 0,
        ...(s.loadError ? { loadFailed: true } : {}),
        ...(hasFailed(s) ? { failed: true } : {}),
        ...(s.workspaceDir ? { workspaceDir: clip(s.workspaceDir, MAX_PATH_CHARS) } : {}),
        ...(s.workCopy ? { workCopy: sentCopy(s.workCopy) } : {}),
        messages: [],
      },
    }));
  let left = plainBytes(messageChars) * SESSIONS_SHARE - jsonBytes(listed.map((l) => l.sent));
  const open = [...new Set(openIds)].flatMap((id) => {
    const found = listed.find((l) => l.session.id === id);
    return found && found.session.messagesLoaded !== false && found.session.messages.length > 0 ? [found] : [];
  });
  open.forEach(({ session, sent }, i) => {
    const room = i === 0 && open.length > 1 ? left * FIRST_THREAD_SHARE : left;
    const { messages, bytes, isCut } = fillThread(session, openWorks, room);
    const isWaitedFor = openWorks.some((o) => o.sessionId === session.id);
    if (i > 1 && isCut && !isWaitedFor) return;
    if (bytes > room) return;
    const omitted = session.messages.length - messages.length;
    Object.assign(sent, {
      messages,
      loaded: true,
      ...(omitted > 0 ? { omitted } : {}),
      ...(isCut ? { partial: true } : {}),
    } satisfies Partial<WireSession>);
    left -= bytes;
  });
  return listed.map((l) => l.sent);
}

/** As many of the newest as fit. */
function fitTerminalList({ state, list }: TerminalSessionList, maxBytes: number): TerminalSessionList {
  let left = maxBytes;
  const end = list.findIndex((s) => {
    left -= jsonBytes(s) + 1;
    return left < 0;
  });
  return { state, list: end < 0 ? list : list.slice(0, end) };
}

/** Shortens the parts of a state that can grow without a limit, so that they fit beside its threads. */
export function fitSnapshot(snapshot: RemoteDesktopSnapshot, messageChars: number): RemoteDesktopSnapshot {
  const room = plainBytes(messageChars) * (1 - SESSIONS_SHARE);
  const { streamingOverlay: overlay, pendingApproval: approval, pendingQuestion: question } = snapshot;
  const detail = approval ? clipToBytes(approval.detail, room * 0.15) : "";
  return {
    ...snapshot,
    // The end is what is being written
    streamingOverlay: overlay && {
      ...overlay,
      content: clipToBytes(overlay.content, room * 0.4, true),
      reasoning: clipToBytes(overlay.reasoning, room * 0.1, true),
    },
    pendingApproval: approval && {
      ...approval,
      summary: clipToBytes(approval.summary, room * 0.02),
      detail,
      ...(detail.length < approval.detail.length ? { shortened: true } : {}),
    },
    pendingQuestion: question && {
      ...question,
      question: clipToBytes(question.question, room * 0.05),
      // Never cut: the phone answers with this text
      options: question.options.slice(0, 20),
    },
    terminalSessions: snapshot.terminalSessions && fitTerminalList(snapshot.terminalSessions, room * 0.15),
    reports: snapshot.reports?.map((r) => ({ ...r, text: clip(r.text, MAX_REPORT_CHARS) })),
    queued: snapshot.queued?.slice(0, 20),
    availableModels: snapshot.availableModels?.slice(0, 100),
    providerHealth: snapshot.providerHealth?.map((p) => ({
      ...p,
      lastError: p.lastError ? clip(p.lastError, 200) : p.lastError,
    })),
  };
}

/** How long the threads can wait before they are sent (0: send them now). Only a running reply makes them wait. */
export function createSessionsGate(intervalMs: number) {
  let sentAt = 0;
  let sentFor = "";
  return (shownFor: string, isRunning: boolean, now: number): number => {
    const wait = isRunning && shownFor === sentFor ? sentAt + intervalMs - now : 0;
    if (wait > 0) return wait;
    sentAt = now;
    sentFor = shownFor;
    return 0;
  };
}

/** Below this, the clocks count as equal: the rest is the way of the message. */
const CLOCK_GAP_MIN_MS = 2_000;

/** How far this device's clock is ahead of the computer's, from the time between sending and receiving. */
export const clockGapOf = (ms: number) => (Math.abs(ms) < CLOCK_GAP_MIN_MS ? 0 : ms);
