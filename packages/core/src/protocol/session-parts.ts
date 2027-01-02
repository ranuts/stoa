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

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  for (const k of Object.keys(objA)) {
    if (!deepEqual(objA[k], objB[k])) return false;
  }
  for (const k of Object.keys(objB)) {
    if (objB[k] !== undefined && !Object.hasOwn(objA, k)) return false;
  }
  return true;
}

function objectEqualExcluding(a: Record<string, unknown>, b: Record<string, unknown>, skipKey: string): boolean {
  if (a === b) return true;
  for (const k of Object.keys(a)) {
    if (k === skipKey) continue;
    if (!deepEqual(a[k], b[k])) return false;
  }
  for (const k of Object.keys(b)) {
    if (k === skipKey) continue;
    if (b[k] !== undefined && !Object.hasOwn(a, k)) return false;
  }
  return true;
}

function diffSteps(now: Step[], before: Step[]): { parts: Array<string | Step>; isUnchanged: boolean } {
  const known = new Map(before.map((item) => [item.id, item]));
  let allSame = now.length === before.length;
  const parts: Array<string | Step> = now.map((item, idx) => {
    const old = known.get(item.id);
    if (!old) {
      allSame = false;
      return item;
    }
    if (old === item || deepEqual(old, item)) {
      if (before[idx]?.id !== item.id) allSame = false;
      return item.id;
    }
    allSame = false;
    return item;
  });
  return { parts, isUnchanged: allSame };
}

function diffMessages(now: Message[], before: Message[]): { parts: Array<string | MessagePart>; isUnchanged: boolean } {
  const known = new Map(before.map((item) => [item.id, item]));
  let allSame = now.length === before.length;
  const parts: Array<string | MessagePart> = now.map((m, idx) => {
    const old = known.get(m.id);
    if (!old) {
      allSame = false;
      return m;
    }
    if (old === m) {
      if (before[idx]?.id !== m.id) allSame = false;
      return m.id;
    }
    const metaSame =
      m.content === old.content &&
      m.reasoning === old.reasoning &&
      m.role === old.role &&
      m.error === old.error &&
      objectEqualExcluding(m as unknown as Record<string, unknown>, old as unknown as Record<string, unknown>, "toolCalls");
    if (m.toolCalls && old.toolCalls) {
      const steps = diffSteps(m.toolCalls, old.toolCalls);
      if (metaSame && steps.isUnchanged) {
        if (before[idx]?.id !== m.id) allSame = false;
        return m.id;
      }
      allSame = false;
      return { ...m, toolCalls: steps.parts };
    }
    if (metaSame && m.toolCalls === old.toolCalls) {
      if (before[idx]?.id !== m.id) allSame = false;
      return m.id;
    }
    allSame = false;
    return m;
  });
  return { parts, isUnchanged: allSame };
}

export function sessionPartsSince(base: string, before: Sessions, now: Sessions): SessionParts {
  const known = new Map(before.map((item) => [item.id, item]));
  const sessions: Array<string | SessionPart> = now.map((s) => {
    const old = known.get(s.id);
    if (!old) return s;
    if (old === s) return s.id;
    const msgs = diffMessages(s.messages, old.messages);
    const metaSame =
      s.title === old.title &&
      s.updatedAt === old.updatedAt &&
      s.workspaceDir === old.workspaceDir &&
      s.loaded === old.loaded &&
      objectEqualExcluding(s as unknown as Record<string, unknown>, old as unknown as Record<string, unknown>, "messages");
    if (metaSame && msgs.isUnchanged) return s.id;
    return { ...s, messages: msgs.parts };
  });
  return { base, sessions };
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
