import process, { run } from "process";

export type FitStatus = "fits" | "tight" | "swap";

export interface HardwareProfile {
  totalRamGb: number;
  usableBudgetGb: number;
  detected: boolean;
}

export interface FitAssessment {
  status: FitStatus;
  neededGb: number;
  label: string;
}

const LONG_CTX_32K_EXTRA_GB = 1.27;

export function buildHardwareProfile(totalRamGb: number, detected: boolean): HardwareProfile {
  const usableBudgetGb = Math.round(totalRamGb * 0.68 * 10) / 10;
  return { totalRamGb, usableBudgetGb, detected };
}

export function evaluateModelFit(
  baseRssGb: number,
  longContext32k: boolean,
  usableBudgetGb: number,
): FitAssessment {
  const neededGb =
    Math.round((baseRssGb + (longContext32k ? LONG_CTX_32K_EXTRA_GB : 0)) * 10) / 10;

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
