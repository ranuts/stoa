import type { Incomplete, StreamCallbacks, WebMessage } from "./web-providers";

const SAVE_EVERY_MS = 1000;
const WRITING_MS = 6000;
const RENEW_AT_MS = 3000;

/** When the tab that writes this answer counts as gone, unless it says more by then. */
export const writingEnd = (msg: WebMessage): number => (msg.isWriting ? (msg.writtenAt ?? 0) + WRITING_MS : 0);

/** Whether some tab is writing this answer right now. */
export const isBeingWritten = (msg: WebMessage, now = Date.now()): boolean => writingEnd(msg) > now;

export function endWriting(msg: WebMessage): void {
  msg.isWriting = undefined;
  msg.writtenAt = Date.now();
}

function keepWriting(msg: WebMessage): void {
  msg.isWriting = true;
  msg.writtenAt = Date.now();
}

/**
 * Streams an answer into `msg`: a new one, or the rest of one that was cut off. Until it is
 * complete it counts as cut off, so whatever ends it early leaves an answer that can be continued.
 */
export async function runAnswer(
  msg: WebMessage,
  signal: AbortSignal,
  stream: (cb: StreamCallbacks) => Promise<Incomplete>,
  on: { change: () => void; save: () => void },
): Promise<void> {
  msg.error = undefined;
  msg.incomplete = "cut-off";
  keepWriting(msg);
  on.save();
  let unsaved = false;
  const changed = () => {
    unsaved = true;
    on.change();
  };
  const timer = setInterval(() => {
    if (signal.aborted) return;
    // A model may think for a long time before its first word
    const isEnding = !isBeingWritten(msg, Date.now() + RENEW_AT_MS);
    if (!unsaved && !isEnding) return;
    unsaved = false;
    keepWriting(msg);
    on.save();
  }, SAVE_EVERY_MS);
  try {
    const end = await stream({
      onReasoning: (c) => {
        msg.reasoning = (msg.reasoning ?? "") + c;
        changed();
      },
      onDelta: (c) => {
        msg.content += c;
        changed();
      },
    });
    if (!signal.aborted) msg.incomplete = end;
  } catch (err) {
    if (!signal.aborted) {
      msg.error = err instanceof Error ? err.message : String(err);
      if (!msg.content) msg.incomplete = undefined;
    }
  } finally {
    clearInterval(timer);
    endWriting(msg);
    on.save();
  }
}
