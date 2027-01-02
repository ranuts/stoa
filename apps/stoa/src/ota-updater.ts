import type { ShowNotice } from "./notice-duration";
import { batch, signal } from "nsh";
import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  promptForUpdate,
  restartToPackage,
  runningPackage,
  shellInfo,
} from "nsh/updater";
import { tr, type Locale } from "./i18n";
import pkg from "../package.json";

export type OtaState = "idle" | "checking" | "downloading" | "ready" | "up-to-date" | "error";

export interface OtaReadyInfo {
  version: string;
  build: number;
  notes?: string | null;
}

export const otaState = signal<OtaState>("idle");
export const otaProgressPct = signal<number>(0);
export const otaReadyInfo = signal<OtaReadyInfo | null>(null);

export const OTA_RESUME_MIN_INTERVAL_MS = 5 * 60 * 1000;
export const OTA_POLL_INTERVAL_MS = 60 * 60 * 1000;

let lastOtaCheckAt = 0;

/** Pure throttle guard for foreground resume & periodic background OTA checks. */
export function shouldCheckOtaOnResume(
  nowMs: number,
  lastCheckAt: number,
  state: OtaState,
  minIntervalMs = OTA_RESUME_MIN_INTERVAL_MS,
): boolean {
  if (state === "checking" || state === "downloading" || state === "ready") {
    return false;
  }
  if (lastCheckAt > 0 && nowMs - lastCheckAt < minIntervalMs) {
    return false;
  }
  return true;
}

export function getRunningBuildLabel(): string {
  try {
    const running = runningPackage();
    if (running) {
      return `v${running.version} · #${running.build}`;
    }
    const shell = shellInfo();
    if (shell?.version && typeof shell.build === "number") {
      return `v${shell.version} · #${shell.build}`;
    }
  } catch {
    // dev / test fallback
  }
  return `v${pkg.version}`;
}

const RESTART_CONFIRM_MS = 10_000;
let restartAskedAt = 0;
let beforeRestartHook: (() => Promise<void>) | null = null;
let restartFailedHook: (() => void) | null = null;
let restarting = false;

/** Registers a cleanup/flush hook invoked before `restartToPackage()` terminates the process. */
export function registerBeforeOtaRestart(hook: (() => Promise<void>) | null, onFailed: (() => void) | null = null): () => void {
  beforeRestartHook = hook;
  restartFailedHook = onFailed;
  return () => {
    if (beforeRestartHook === hook) beforeRestartHook = null;
    if (restartFailedHook === onFailed) restartFailedHook = null;
  };
}

export async function applyDownloadedOta(
  locale: Locale,
  desktop: boolean,
  onNotice: ShowNotice,
  isReplying?: () => boolean,
): Promise<void> {
  if (restarting) return;
  if (isReplying?.() && Date.now() - restartAskedAt > RESTART_CONFIRM_MS) {
    restartAskedAt = Date.now();
    onNotice(tr(locale, "ota.restartCutsReply"));
    return;
  }
  restartAskedAt = 0;
  restarting = true;
  try {
    if (beforeRestartHook) {
      await Promise.race([
        beforeRestartHook().catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, 1500)),
      ]);
    }
    await restartToPackage();
  } catch (err) {
    restartFailedHook?.();
    const code = (err as { code?: string } | null)?.code;
    if (!desktop && code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
      onNotice(tr(locale, "ota.reopenToApply"));
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    onNotice(tr(locale, "ota.restartFailed", { error: msg.slice(0, 100) }), true);
  } finally {
    restarting = false;
  }
}

export async function checkOtaIfStale(opts: {
  locale: Locale;
  desktop: boolean;
  minIntervalMs?: number;
  onNotice: ShowNotice;
}): Promise<OtaState> {
  if (!shouldCheckOtaOnResume(Date.now(), lastOtaCheckAt, otaState(), opts.minIntervalMs)) {
    return otaState();
  }
  return checkAndDownloadOta({
    locale: opts.locale,
    desktop: opts.desktop,
    quiet: true,
    onNotice: opts.onNotice,
  });
}

export async function checkAndDownloadOta(opts: {
  locale: Locale;
  desktop: boolean;
  quiet?: boolean;
  onNotice: ShowNotice;
  /** A restart would cut off a reply; the user is asked to press again. */
  isReplying?: () => boolean;
}): Promise<OtaState> {
  if (otaState() === "checking" || otaState() === "downloading") {
    return otaState();
  }
  if (otaState() === "ready" && otaReadyInfo()) {
    if (!opts.quiet) {
      await applyDownloadedOta(opts.locale, opts.desktop, opts.onNotice, opts.isReplying);
    }
    return "ready";
  }

  lastOtaCheckAt = Date.now();
  const bcp47 = opts.locale === "zh" ? "zh-CN" : "en";
  batch(() => {
    otaState.set("checking");
    otaProgressPct.set(0);
  });
  try {
    const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
        promise.then(
          (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });
    const pkgUpdate = await withTimeout(checkForPackage({ locale: bcp47 }), 25_000, "OTA check");
    if (pkgUpdate) {
      otaState.set("downloading");
      if (!opts.quiet) {
        opts.onNotice(
          tr(opts.locale, "ota.downloading", {
            version: pkgUpdate.version,
            build: pkgUpdate.build,
          }),
        );
      }
      await withTimeout(
        downloadPackage((prog) => {
          if (prog.total && prog.total > 0) {
            otaProgressPct.set(Math.min(100, Math.round((prog.received / prog.total) * 100)));
          }
        }),
        120_000,
        "OTA download",
      );
      batch(() => {
        otaProgressPct.set(100);
        otaReadyInfo.set({
          version: pkgUpdate.version,
          build: pkgUpdate.build,
          notes: pkgUpdate.notes ?? null,
        });
        otaState.set("ready");
      });
      opts.onNotice(
        tr(opts.locale, opts.desktop ? "ota.readyDesktop" : "ota.readyMobile", {
          version: pkgUpdate.version,
          build: pkgUpdate.build,
        }),
      );
      return "ready";
    }

    if (!opts.quiet) {
      const appUpdate = await checkForUpdate({ locale: bcp47 });
      if (appUpdate) {
        await promptForUpdate({ locale: bcp47, quiet: false });
        otaState.set("idle");
        return "idle";
      }
      otaState.set("up-to-date");
      opts.onNotice(tr(opts.locale, "ota.upToDate"));
    } else {
      otaState.set("up-to-date");
    }
    return "up-to-date";
  } catch (err) {
    batch(() => {
      otaState.set("error");
      otaReadyInfo.set(null);
    });
    if (!opts.quiet) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.onNotice(tr(opts.locale, "ota.checkFailed", { error: msg.slice(0, 100) }), true);
    }
    return "error";
  }
}
