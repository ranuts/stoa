import type { EngineBackend } from "@stoa/core/types";
import { BACKEND_DRIVERS, type DesktopPlatform, resolveEffectiveBackend } from "./backends";
import { evaluateModelFit, type ContextMode, type HardwareProfile } from "./fit-math";
import type { GgufHeaderMetadata } from "./gguf-header";
import type { ModelSpec } from "./models";

export type SpecMode = "ngram" | "draft" | "mtp";

export interface LocalSamplingProfile {
  minP: number;
  repeatPenalty: number;
  presencePenalty: number;
}

export interface LocalTuningRecommendation {
  backend: EngineBackend;
  contextMode: ContextMode;
  specMode: SpecMode;
  cpuMoeOffload: boolean;
  ecoMode: boolean;
  compactKv: boolean;
  sampling: LocalSamplingProfile;
  /** Short human-readable rationale for telemetry / UI hints. */
  reason: string;
}

const DRAFT_OVERHEAD_GB = 0.7;

export function isUltraLowBitQuant(
  model: Pick<ModelSpec, "quant" | "isUltraLowBit">,
  ggufMeta?: Pick<GgufHeaderMetadata, "estimatedBpw">,
): boolean {
  if (model.isUltraLowBit) return true;
  if (typeof ggufMeta?.estimatedBpw === "number" && ggufMeta.estimatedBpw <= 2.75) return true;
  return /\b(?:IQ1|IQ2|UD-IQ1|UD-IQ2|Q2_K|SUB-2BIT)/i.test(model.quant);
}

/**
 * Returns anti-repetition sampling defaults tuned by quantization tier.
 * Sub-2-bit / IQ1 / IQ2 & looped architectures amplify quantization error over long
 * contexts, so they receive firmer presence & repetition penalties than Q4/Q6 weights.
 */
export function recommendSamplingProfile(
  model: Pick<ModelSpec, "quant" | "isUltraLowBit">,
  ggufMeta?: Pick<GgufHeaderMetadata, "estimatedBpw">,
): LocalSamplingProfile {
  if (isUltraLowBitQuant(model, ggufMeta)) {
    return { minP: 0.05, repeatPenalty: 1.08, presencePenalty: 0.25 };
  }
  return { minP: 0.05, repeatPenalty: 1.05, presencePenalty: 0.1 };
}

/**
 * Hardware-aware local inference auto-tuner.
 * Selects backend, KV quantization tier, speculative decoding mode (automatically
 * stepping down draft speculation when context >32K or RAM is tight), MoE CPU offload,
 * and anti-repetition sampling so users pick models rather than low-level flags.
 */
export function recommendLocalTuning(
  model: ModelSpec,
  hw: HardwareProfile,
  opts?: {
    requestedBackend?: EngineBackend;
    platform?: DesktopPlatform | "ios" | "android" | "web";
    desiredContext?: ContextMode;
    ggufMeta?: GgufHeaderMetadata;
  },
): LocalTuningRecommendation {
  const platform = opts?.platform ?? "macos";
  const backend = resolveEffectiveBackend(model, opts?.requestedBackend ?? "llama.cpp", platform);
  const driverCaps = BACKEND_DRIVERS[backend].capabilities;
  const ggufMeta = opts?.ggufMeta;
  const isMoe = Boolean(model.isMoe || ggufMeta?.isMoe);
  const reasons: string[] = [];

  // 1. Choose KV cache tier by actual hardware fit rather than blindly forcing 32K Q8 on 8–16 GB machines
  let contextMode: ContextMode;
  if (opts?.desiredContext) {
    contextMode = opts.desiredContext;
  } else {
    const fit32q8 = evaluateModelFit(model.rssGb, "32k-q8", hw.usableBudgetGb, 0, ggufMeta);
    const fit32q8q4 = evaluateModelFit(model.rssGb, "32k-q8q4", hw.usableBudgetGb, 0, ggufMeta);
    if (hw.totalRamGb >= 32 && fit32q8.status === "fits") {
      contextMode = "32k-q8";
      reasons.push("32K Q8 KV fits comfortably");
    } else if (fit32q8q4.status !== "swap") {
      contextMode = "32k-q8q4";
      reasons.push("K=Q8 / V=Q4 halves KV bandwidth");
    } else {
      contextMode = "16k";
      reasons.push("16K KV avoids VRAM swap");
    }
  }

  const baseFit = evaluateModelFit(model.rssGb, contextMode, hw.usableBudgetGb, 0, ggufMeta);
  const draftFit = evaluateModelFit(
    model.rssGb,
    contextMode,
    hw.usableBudgetGb,
    DRAFT_OVERHEAD_GB,
    ggufMeta,
  );

  // 2. Speculative decoding: driven by backend capabilities + RAM headroom + context budget
  let specMode: SpecMode = "ngram";
  if (driverCaps.supportsSpeculativeDecoding) {
    if (driverCaps.supportsMtp && model.supportsMtp && contextMode !== "64k-q4") {
      specMode = "mtp";
      reasons.push("MTP speculation enabled");
    } else if (model.draftHfRepo && contextMode !== "64k-q4" && draftFit.status === "fits") {
      specMode = "draft";
      reasons.push("draft model fits RAM");
    } else if (contextMode === "64k-q4") {
      specMode = "ngram";
      reasons.push("ngram-only above 32K context");
    }
  }

  const cpuMoeOffload = Boolean(driverCaps.supportsCpuMoeOffload && isMoe && baseFit.status !== "fits");
  if (cpuMoeOffload) reasons.push("CPU MoE offload enabled");

  const headroomGb = hw.usableBudgetGb - baseFit.neededGb;
  const ecoMode = baseFit.status === "swap" || (hw.totalRamGb <= 16 && headroomGb < 1.5);
  const compactKv = hw.totalRamGb <= 16 || contextMode === "64k-q4" || baseFit.status !== "fits";
  const sampling = recommendSamplingProfile(model, ggufMeta);
  if (isUltraLowBitQuant(model, ggufMeta)) reasons.push("anti-repetition sampling for low-bit quant");

  return {
    backend,
    contextMode,
    specMode,
    cpuMoeOffload,
    ecoMode,
    compactKv,
    sampling,
    reason: reasons.join(" · ") || "Balanced local defaults",
  };
}
