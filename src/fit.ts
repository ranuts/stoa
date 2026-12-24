import process, { run } from "process";

export type FitStatus = "fits" | "tight" | "swap";
export type ContextMode = "16k" | "32k-q8" | "32k-q8q4";

export interface HardwareProfile {
  totalRamGb: number;
  usableBudgetGb: number;
  wiredUnlockMb: number;
  detected: boolean;
}

export interface FitAssessment {
  status: FitStatus;
  neededGb: number;
  label: string;
}

const EXTRA_GB_BY_CTX: Record<ContextMode, number> = {
  "16k": 0,
  "32k-q8": 1.27,
  "32k-q8q4": 0.95,
};

export function buildHardwareProfile(totalRamGb: number, detected: boolean): HardwareProfile {
  const usableBudgetGb = Math.round(totalRamGb * 0.68 * 10) / 10;
  // Always leave at least 3 GB for macOS when computing temporary GPU wired-limit hint.
  const safeUnlockGb = Math.max(8, totalRamGb - 3);
  const wiredUnlockMb = Math.round(safeUnlockGb * 1024);
  return { totalRamGb, usableBudgetGb, wiredUnlockMb, detected };
}

export function wiredLimitCommand(profile: HardwareProfile): string {
  return `sudo sysctl iogpu.wired_limit_mb=${profile.wiredUnlockMb}`;
}

export function evaluateModelFit(
  baseRssGb: number,
  contextMode: ContextMode,
  usableBudgetGb: number,
  extraDraftGb = 0,
): FitAssessment {
  const neededGb =
    Math.round((baseRssGb + EXTRA_GB_BY_CTX[contextMode] + extraDraftGb) * 10) / 10;

  if (neededGb <= usableBudgetGb * 0.82) {
    return { status: "fits", neededGb, label: `Fits (${neededGb} GB)` };
  }
  if (neededGb <= usableBudgetGb) {
    return { status: "tight", neededGb, label: `Tight (${neededGb} GB)` };
  }
  return { status: "swap", neededGb, label: `Swap Risk (${neededGb} GB)` };
}

/**
 * Reads physical system memory on macOS via sysctl without shell invocation.
 * Falls back gracefully to a 16 GB baseline in headless tests or other platforms.
 */
export async function detectHardwareProfile(): Promise<HardwareProfile> {
  if (process.platform === "macos") {
    try {
      const out = await run("/usr/sbin/sysctl", ["-n", "hw.memsize"], { timeoutMs: 2000 });
      const bytes = Number(out.stdout.trim());
      if (Number.isFinite(bytes) && bytes > 0) {
        const gb = Math.round(bytes / (1024 * 1024 * 1024));
        return buildHardwareProfile(gb, true);
      }
    } catch {
      // Fallback below
    }
  }
  return buildHardwareProfile(16, false);
}
