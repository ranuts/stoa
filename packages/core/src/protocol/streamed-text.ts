/** The reply being written, as a phone receives it several times a second. */
export interface StreamedText {
  msgId: string;
  content: string;
  reasoning: string;
  /** Names one text that only grows; a new name means that it started over. Older desktops send none. */
  run?: string;
  /** Set when only what follows these many characters was sent. */
  after?: { content: number; reasoning: number };
}

/** How much of a text the other side already has. */
export interface HeldText {
  run: string;
  content: number;
  reasoning: number;
}

export const continuesText = (before: StreamedText | null | undefined, now: StreamedText): boolean =>
  before?.msgId === now.msgId &&
  now.content.startsWith(before.content) &&
  now.reasoning.startsWith(before.reasoning);

export const heldOf = (text: StreamedText | null | undefined): HeldText | null =>
  text?.run ? { run: text.run, content: text.content.length, reasoning: text.reasoning.length } : null;

/** The text without the part that the other side has. */
export function textSince(text: StreamedText, held: HeldText | null): StreamedText {
  if (!held || held.run !== text.run) return text;
  if (
    !Number.isInteger(held.content) ||
    held.content < 0 ||
    !Number.isInteger(held.reasoning) ||
    held.reasoning < 0
  ) {
    return text;
  }
  if (held.content > text.content.length || held.reasoning > text.reasoning.length) return text;
  return {
    ...text,
    content: text.content.slice(held.content),
    reasoning: text.reasoning.slice(held.reasoning),
    after: { content: held.content, reasoning: held.reasoning },
  };
}

/** Puts a sent part behind what is held; null when something in between is missing. */
export function joinText(held: StreamedText | null, sent: StreamedText): StreamedText | null {
  const { after, ...text } = sent;
  if (!after) return text;
  if (
    !Number.isInteger(after.content) ||
    after.content < 0 ||
    !Number.isInteger(after.reasoning) ||
    after.reasoning < 0
  ) {
    return null;
  }
  if (!held || held.run !== text.run) return null;
  if (held.content.length < after.content || held.reasoning.length < after.reasoning) return null;
  return {
    ...text,
    content: held.content.slice(0, after.content) + text.content,
    reasoning: held.reasoning.slice(0, after.reasoning) + text.reasoning,
  };
}
