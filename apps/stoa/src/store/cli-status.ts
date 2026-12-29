import { effect, lifecycle, untracked } from "nsh";
import { type DetectedCliAgent, detectedCliAgents, detectInstalledCliAgents } from "../cli-backend";
import type { AppStore } from "./useAppStore";

/** A scan starts a dozen programs, so these only follow a real pause. */
const MENU_MIN_AGE_MS = 10_000;
const FOCUS_MIN_AGE_MS = 60_000;

let scan: Promise<DetectedCliAgent[]> | null = null;
let scannedAt = 0;

/** A scan that got no answer in time says nothing about a login known from an earlier one. */
function keepKnownLogins(found: DetectedCliAgent[], before: DetectedCliAgent[]): DetectedCliAgent[] {
  return found.map((cli) => {
    if (cli.authStatus !== "unknown") return cli;
    const known = before.find((b) => b.id === cli.id);
    return known?.authStatus === "ready" ? known : cli;
  });
}

/**
 * Looks which subscription programs are signed in, and updates everything that shows them. Joins a
 * scan that is running, and skips one when the last ended less than `minAgeMs` ago.
 */
export function refreshCliStatus({
  minAgeMs = 0,
  detect = detectInstalledCliAgents,
} = {}): Promise<DetectedCliAgent[]> {
  if (scan) return scan;
  const before = untracked(() => detectedCliAgents()) ?? [];
  if (minAgeMs > 0 && Date.now() - scannedAt < minAgeMs) return Promise.resolve(before);
  scan = detect()
    .then((found) => {
      const known = keepKnownLogins(found, before);
      detectedCliAgents.set(known);
      return known;
    })
    .finally(() => {
      scan = null;
      scannedAt = Date.now();
    });
  return scan;
}

/** Keeps the status current: the user signs in and out in a terminal while the app is open. */
export function registerCliStatus(
  store: AppStore,
  refresh: (opts?: { minAgeMs?: number }) => Promise<unknown> = refreshCliStatus,
  appState: () => string = lifecycle,
): void {
  // The next occasion tries again
  const start = (minAgeMs?: number) => void refresh({ minAgeMs }).catch(() => undefined);
  effect(() => {
    if (store.hydrated()) start();
  });
  effect(() => {
    if (store.hydrated() && appState() === "active") start(FOCUS_MIN_AGE_MS);
  });
  effect(() => {
    if (store.hydrated() && store.activePopover() === "model") start(MENU_MIN_AGE_MS);
  });
  effect(() => {
    const ready = store.readyClis();
    if (!store.hydrated() || ready.length === 0) return;
    store.cloudProviderModels.update((prev) => {
      const isSame = ready.every((c) => prev[c.providerId]?.join("\n") === c.discoveredModels.join("\n"));
      if (isSame) return prev;
      return { ...prev, ...Object.fromEntries(ready.map((c) => [c.providerId, c.discoveredModels])) };
    });
  });
}
