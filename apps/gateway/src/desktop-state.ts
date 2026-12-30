import crypto from "node:crypto";
import { continuesText, type RemoteDesktopSnapshot, type StreamedText, textSince } from "@stoa/core/protocol";
import { getDesktopHostCapabilities } from "./platform/host-adapter.ts";

/** Names this run: a phone repeats it in every command, so nothing recorded before a restart is accepted after it. */
export const stateEpoch = crypto.randomUUID().slice(0, 13);

let count = 0;
/** As the desktop sent it: without `sessions` when only the rest changed. */
let latestWire: RemoteDesktopSnapshot | null = null;
let latestFull: RemoteDesktopSnapshot | null = null;

let textRuns = 0;
/** Names the text, so that a phone can say how much of it it has. */
function withRun(text: StreamedText): StreamedText {
  const before = latestFull?.streamingOverlay;
  return { ...text, run: before?.run && continuesText(before, text) ? before.run : `${stateEpoch}-${++textRuns}` };
}

export function setDesktopState(snapshot: RemoteDesktopSnapshot): void {
  const enriched: RemoteDesktopSnapshot = {
    ...snapshot,
    hostCapabilities: snapshot.hostCapabilities ?? getDesktopHostCapabilities(),
    streamingOverlay: snapshot.streamingOverlay ? withRun(snapshot.streamingOverlay) : null,
  };
  latestWire = enriched;
  count += 1;
  latestFull = { ...enriched, sessions: enriched.sessions ?? latestFull?.sessions ?? [] };
}

/** Read-only covers this computer's screen too. Until the desktop told its mode, nothing may be clicked. */
export const mayControlScreen = () =>
  latestWire?.permissionMode === "ask" || latestWire?.permissionMode === "auto";
export const latestState = () => latestFull;
/** The state without what a phone says it has: `<sessionsRev> <run> <content length> <reasoning length>`. */
export function stateFor(known: string): RemoteDesktopSnapshot | null {
  if (!latestFull) return null;
  // It may be kept for long; the phone compares this with its own clock
  const sentAt = Date.now();
  if (!known) return { ...latestFull, sentAt };
  const [sessionsRev, run = "", content = "", reasoning = ""] = known.split(" ");
  const { sessions, ...rest } = latestFull;
  const text = latestFull.streamingOverlay;
  return {
    ...rest,
    sentAt,
    ...(sessionsRev && sessionsRev === latestFull.sessionsRev ? {} : { sessions }),
    streamingOverlay: text && textSince(text, { run, content: Number(content), reasoning: Number(reasoning) }),
  };
}
export const latestWireState = () => latestWire;
export const stateVersion = () => `${stateEpoch}-${count}`;
