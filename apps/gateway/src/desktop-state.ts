import crypto from "node:crypto";
import { continuesText, type RemoteDesktopSnapshot, sessionPartsSince, type StreamedText, textSince } from "@stoa/core/protocol";
import { getDesktopHostCapabilities } from "./platform/host-adapter.ts";

/** Names this run: a phone repeats it in every command, so nothing recorded before a restart is accepted after it. */
export const stateEpoch = crypto.randomUUID().slice(0, 13);

let count = 0;
/** As the desktop sent it: without `sessions` when only the rest changed. */
let latestWire: RemoteDesktopSnapshot | null = null;
let latestFull: RemoteDesktopSnapshot | null = null;
const stateWaiters = new Set<() => void>();

/** Phones on the same Wi-Fi ask one after another, so one of them may be a little behind. */
const KEPT_VERSIONS = 3;
let versions: Array<{ rev: string; sessions: NonNullable<RemoteDesktopSnapshot["sessions"]> }> = [];

/** The state with only what changed of its threads, if it is still known what this version of them was. */
export function withSessionParts(snap: RemoteDesktopSnapshot, heldRev: string): RemoteDesktopSnapshot {
  const { sessions, ...rest } = snap;
  const held = versions.find((v) => v.rev === heldRev);
  return held && sessions ? { ...rest, sessionParts: sessionPartsSince(heldRev, held.sessions, sessions) } : snap;
}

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
  const { sessionsRev: rev, sessions } = snapshot;
  if (sessions) versions = [{ rev, sessions }, ...versions.filter((v) => v.rev !== rev)].slice(0, KEPT_VERSIONS);
  latestWire = enriched;
  count += 1;
  latestFull = { ...enriched, sessions: enriched.sessions ?? latestFull?.sessions ?? [] };
  if (stateWaiters.size > 0) {
    const waiters = [...stateWaiters];
    stateWaiters.clear();
    for (const wake of waiters) wake();
  }
}

/**
 * Waits up to `waitMs` for `stateVersion()` to advance past `knownVersion`, or for the response
 * socket to close. Enables push-grade LAN sync without short-polling radio wakeups.
 */
export function waitForStateChange(
  knownVersion: string,
  waitMs: number,
  res: { once(ev: "close", fn: () => void): unknown; off(ev: "close", fn: () => void): unknown },
): Promise<void> {
  const clamped = Math.max(0, Math.min(25_000, Math.floor(waitMs)));
  if (!knownVersion || clamped <= 0 || stateVersion() !== knownVersion) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stateWaiters.delete(finish);
      res.off("close", finish);
      resolve();
    };
    const timer = setTimeout(finish, clamped);
    stateWaiters.add(finish);
    res.once("close", finish);
  });
}

/** Read-only covers this computer's screen too. Until the desktop told its mode, nothing may be clicked. */
export const mayControlScreen = () =>
  latestWire?.permissionMode === "ask" || latestWire?.permissionMode === "auto";
export const latestState = () => latestFull;
/** The state without what a phone says it has: `<sessionsRev> <run> <content length> <reasoning length>`. */
export function stateFor(known: string, readsSessionParts: boolean): RemoteDesktopSnapshot | null {
  if (!latestFull) return null;
  // It may be kept for long; the phone compares this with its own clock
  const sentAt = Date.now();
  if (!known) return { ...latestFull, sentAt };
  const [rawRev, run = "", content = "", reasoning = ""] = known.split(" ");
  const sessionsRev = rawRev === "-" ? "" : rawRev;
  const { sessions: _, ...withoutSessions } = latestFull;
  const state =
    sessionsRev && sessionsRev === latestFull.sessionsRev
      ? withoutSessions
      : withSessionParts(latestFull, readsSessionParts ? sessionsRev : "");
  const text = latestFull.streamingOverlay;
  return {
    ...state,
    sentAt,
    streamingOverlay: text && textSince(text, { run, content: Number(content), reasoning: Number(reasoning) }),
  };
}
export const latestWireState = () => latestWire;
export const stateVersion = () => `${stateEpoch}-${count}`;
