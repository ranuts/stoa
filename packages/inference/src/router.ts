import type { RouteTarget } from "@stoa/core/types";

/** Why a model was picked; `notices.route*` words it. */
export type RouteKind = "vision" | "long" | "hard" | "chat";

export interface RouteAdvice {
  suggestedRoute: RouteTarget;
  suggestedModelId?: string;
  maxTokens: number;
  kind: RouteKind;
}

const HARD_LOGIC_KEYWORDS = [
  "race condition",
  "deadlock",
  "async",
  "mutex",
  "stack trace",
  "typeerror",
  "referenceerror",
  "segfault",
  "proof",
  "theorem",
  "竞态",
  "死锁",
  "并发",
  "排错",
  "堆栈",
  "证明",
  "水池",
  "概率",
  "方程",
];

function isHardLogicPrompt(prompt: string): boolean {
  const lower = prompt.toLowerCase();
  return HARD_LOGIC_KEYWORDS.some((kw) => lower.includes(kw));
}

export interface LocalModelCandidate {
  id: string;
  supportsVision?: boolean;
  ramGb?: number;
  maxContextTokens?: number;
  /** False when it needs more memory than this computer can spare. */
  fits?: boolean;
}

export interface RouterPoolHints {
  cachedLocalModels?: LocalModelCandidate[];
  hasReadyCloud?: boolean;
}

/** Below this a model has about 2 to 3 billion parameters. */
const SMALL_MODEL_GB = 4;

const CATALOG_SEED_MODEL: Record<"vision" | "hard" | "chat", string> = {
  vision: "gemma4-e4b",
  hard: "gemma4-12b",
  chat: "qwen3.5-9b",
};

/**
 * Capability-scored local model selector.
 * Scores downloaded local models by modality fit, context budget, and size tier
 * instead of locking to hardcoded model IDs; falls back to catalog seed IDs only
 * when no local pool hints are supplied.
 */
function pickLocalModel(
  hints: RouterPoolHints | undefined,
  tier: "vision" | "hard" | "chat" | "long",
  estimatedPromptTokens = 0,
): string {
  const cached = hints?.cachedLocalModels;
  if (!cached || cached.length === 0) {
    return tier === "long" ? CATALOG_SEED_MODEL.hard : CATALOG_SEED_MODEL[tier];
  }
  // Never prefer a cached model that overflows RAM when a fitting model exists;
  // among fitting models, avoid tiny models unless no larger model can answer.
  const fitting = cached.filter((m) => m.fits !== false);
  const base = fitting.length > 0 ? fitting : cached;
  const larger = base.filter((m) => (m.ramGb ?? 6) >= SMALL_MODEL_GB);
  const canAnswer = tier === "vision" ? larger.some((m) => m.supportsVision) : larger.length > 0;
  const pool = canAnswer ? larger : base;
  const scored = pool.map((m) => {
    let score = 0;
    const ram = m.ramGb ?? 6;
    const ctx = m.maxContextTokens ?? 32_768;
    if (tier === "vision") {
      if (m.supportsVision) score += 100;
      score -= ram * 0.5;
    } else if (tier === "hard") {
      score += ram * 4;
      if (ctx >= 32_768) score += 10;
    } else if (tier === "long") {
      if (ctx >= Math.max(32_768, estimatedPromptTokens * 2)) score += 100;
      score += ctx / 4096;
      score += ram;
    } else {
      // Fast daily chat prefers compact, lower-RAM models
      score += Math.max(0, 32 - ram) * 2;
      if (!m.supportsVision) score += 1;
    }
    return { id: m.id, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].id;
}

/**
 * Zero-latency capability-aware router that recommends model/route switches based on prompt shape, attachments, cloud readiness,
 * and currently downloaded local models.
 */
export function recommendRoute(
  prompt: string,
  hasImages: boolean,
  hints?: RouterPoolHints,
): RouteAdvice {
  const len = prompt.length;
  const estTokens = Math.ceil(len / 3.5);

  if (hasImages) {
    return {
      suggestedRoute: "local",
      suggestedModelId: pickLocalModel(hints, "vision", estTokens),
      maxTokens: 0,
      kind: "vision",
    };
  }

  if (len > 14000) {
    // Only route to cloud when cloud is ready (or unknown/unspecified); otherwise keep local on largest context model
    if (hints?.hasReadyCloud === false && hints.cachedLocalModels && hints.cachedLocalModels.length > 0) {
      return {
        suggestedRoute: "local",
        suggestedModelId: pickLocalModel(hints, "long", estTokens),
        maxTokens: 0,
        kind: "long",
      };
    }
    return {
      suggestedRoute: "cloud",
      maxTokens: 0,
      kind: "long",
    };
  }

  if (isHardLogicPrompt(prompt)) {
    return {
      suggestedRoute: "local",
      suggestedModelId: pickLocalModel(hints, "hard", estTokens),
      maxTokens: 0,
      kind: "hard",
    };
  }

  return {
    suggestedRoute: "local",
    suggestedModelId: pickLocalModel(hints, "chat", estTokens),
    maxTokens: 0,
    kind: "chat",
  };
}
