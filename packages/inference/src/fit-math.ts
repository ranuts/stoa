import { estimateKvCacheGbFromGguf, type GgufHeaderMetadata } from "./gguf-header";

export type FitStatus = "fits" | "tight" | "swap";
export type ContextMode = "16k" | "32k-q8" | "32k-q8q4" | "64k-q4";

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
  "64k-q4": 1.45,
};

const CTX_KV_SPEC: Record<ContextMode, { tokens: number; kBytes: number; vBytes: number }> = {
  "16k": { tokens: 16384, kBytes: 2, vBytes: 2 },
  "32k-q8": { tokens: 32768, kBytes: 1, vBytes: 1 },
  "32k-q8q4": { tokens: 32768, kBytes: 1, vBytes: 0.5 },
  "64k-q4": { tokens: 65536, kBytes: 0.5, vBytes: 0.5 },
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

export function extraKvGbForContext(
  contextMode: ContextMode,
  ggufMeta?: Pick<GgufHeaderMetadata, "blockCount" | "kvHeadCount" | "headDim">,
): number {
  if (ggufMeta) {
    const spec = CTX_KV_SPEC[contextMode];
    const base16 = estimateKvCacheGbFromGguf(ggufMeta, 16384, 2, 2);
    const target = estimateKvCacheGbFromGguf(ggufMeta, spec.tokens, spec.kBytes, spec.vBytes);
    if (base16 !== null && target !== null) {
      return Math.max(0, Math.round((target - base16) * 100) / 100);
    }
  }
  return EXTRA_GB_BY_CTX[contextMode];
}

export function evaluateModelFit(
  baseRssGb: number,
  contextMode: ContextMode,
  usableBudgetGb: number,
  extraDraftGb = 0,
  ggufMeta?: Pick<GgufHeaderMetadata, "blockCount" | "kvHeadCount" | "headDim">,
): FitAssessment {
  const extraKv = extraKvGbForContext(contextMode, ggufMeta);
  const neededGb = Math.round((baseRssGb + extraKv + extraDraftGb) * 10) / 10;

  if (neededGb <= usableBudgetGb * 0.82) {
    return { status: "fits", neededGb, label: `Fits (${neededGb} GB)` };
  }
  if (neededGb <= usableBudgetGb) {
    return { status: "tight", neededGb, label: `Tight (${neededGb} GB)` };
  }
  return { status: "swap", neededGb, label: `Swap Risk (${neededGb} GB)` };
}
