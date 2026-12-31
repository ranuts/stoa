import type { RemoteDesktopSnapshot } from "./gateway-protocol";

type Sessions = NonNullable<RemoteDesktopSnapshot["sessions"]>;
type Session = Sessions[number];
type Message = Session["messages"][number];
type Step = NonNullable<Message["toolCalls"]>[number];

/** An id alone stands for the item as the base has it. */
type MessagePart = Omit<Message, "toolCalls"> & { toolCalls?: Array<string | Step> };
type SessionPart = Omit<Session, "messages"> & { messages: Array<string | MessagePart> };

/** One version of the threads, told by what differs from an earlier one. What is not named is gone. */
export interface SessionParts {
  /** The `sessionsRev` it can be put on. */
  base: string;
  sessions: Array<string | SessionPart>;
}

function changed<T extends { id: string }, P>(now: T[], before: T[], partOf: (item: T, old: T) => P): Array<string | T | P> {
  const known = new Map(before.map((item) => [item.id, item]));
  return now.map((item) => {
    const old = known.get(item.id);
    if (!old) return item;
    if (old === item) return item.id;
    return JSON.stringify(old) === JSON.stringify(item) ? item.id : partOf(item, old);
  });
}

export function sessionPartsSince(base: string, before: Sessions, now: Sessions): SessionParts {
  const messagePart = (m: Message, old: Message): MessagePart =>
    m.toolCalls && old.toolCalls ? { ...m, toolCalls: changed(m.toolCalls, old.toolCalls, (step) => step) } : m;
  return {
    base,
    sessions: changed(now, before, (s, old): SessionPart => ({
      ...s,
      messages: changed(s.messages, old.messages, messagePart),
    })),
  };
}

/** Puts the parts on the version they were made from; null when that lacks something they name. */
export function joinSessionParts(before: Sessions, parts: SessionParts): Sessions | null {
  let isComplete = true;
  const fill = <T extends { id: string }, P extends { id: string }>(
    items: Array<string | P>,
    held: T[],
    join: (part: P, old: T | undefined) => T,
  ): T[] => {
    const known = new Map(held.map((item) => [item.id, item]));
    return items.flatMap((item) => {
      if (typeof item !== "string") return [join(item, known.get(item.id))];
      const old = known.get(item);
      if (!old) isComplete = false;
      return old ? [old] : [];
    });
  };
  const joinMessage = ({ toolCalls, ...m }: MessagePart, old: Message | undefined): Message =>
    toolCalls ? { ...m, toolCalls: fill(toolCalls, old?.toolCalls ?? [], (step: Step) => step) } : m;
  const sessions = fill(parts.sessions, before, (s: SessionPart, old: Session | undefined): Session => ({
    ...s,
    messages: fill(s.messages, old?.messages ?? [], joinMessage),
  }));
  return isComplete ? sessions : null;
}
