import crypto from "node:crypto";
import type { RemoteDesktopSnapshot } from "@stoa/core/protocol";
import { getDesktopHostCapabilities } from "./platform/host-adapter.ts";

/** Names this run: a phone repeats it in every command, so nothing recorded before a restart is accepted after it. */
export const stateEpoch = crypto.randomUUID().slice(0, 13);

let count = 0;
/** As the desktop sent it: without `sessions` when only the rest changed. */
let latestWire: RemoteDesktopSnapshot | null = null;
let latestFull: RemoteDesktopSnapshot | null = null;

export function setDesktopState(snapshot: RemoteDesktopSnapshot): void {
  const enriched: RemoteDesktopSnapshot = {
    ...snapshot,
    hostCapabilities: snapshot.hostCapabilities ?? getDesktopHostCapabilities(),
  };
  latestWire = enriched;
  count += 1;
  latestFull = { ...enriched, sessions: enriched.sessions ?? latestFull?.sessions ?? [] };
}

/** Read-only covers this computer's screen too. Until the desktop told its mode, nothing may be clicked. */
export const mayControlScreen = () =>
  latestWire?.permissionMode === "ask" || latestWire?.permissionMode === "auto";
export const latestState = () => latestFull;
export const latestWireState = () => latestWire;
export const stateVersion = () => `${stateEpoch}-${count}`;
