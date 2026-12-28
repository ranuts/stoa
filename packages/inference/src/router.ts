import type { RouteTarget } from "@stoa/core/types";

/** Why a model was picked; `notices.route*` words it. */
export type RouteKind = "vision" | "long" | "hard" | "chat";

export interface RouteAdvice {
  suggestedRoute: RouteTarget;
  suggestedModelId?: string;
  enableThinking: boolean;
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

export interface RouterPoolHints {
  cachedLocalModels?: Array<{ id: string; supportsVision?: boolean; ramGb?: number }>;
  hasReadyCloud?: boolean;
}

function pickLocalModel(
  fallbackId: string,
  hints: RouterPoolHints | undefined,
  tier: "vision" | "hard" | "chat",
): string {
  const cached = hints?.cachedLocalModels;
  if (!cached || cached.length === 0) return fallbackId;
  if (cached.some((m) => m.id === fallbackId)) return fallbackId;
  if (tier === "vision") {
    const vis = cached.find((m) => m.supportsVision);
    return vis?.id ?? cached[0].id;
  }
  const sorted = [...cached].sort((a, b) => (a.ramGb ?? 0) - (b.ramGb ?? 0));
  return tier === "hard" ? sorted[sorted.length - 1].id : sorted[0].id;
}

/**
 * Zero-latency heuristic router that selects optimal Thinking budget and
 * recommends model/route switches based on prompt shape, attachments, and
 * currently downloaded local models.
 */
export function recommendRoute(
  prompt: string,
  hasImages: boolean,
  hints?: RouterPoolHints,
): RouteAdvice {
  const len = prompt.length;

  if (hasImages) {
    return {
      suggestedRoute: "local",
      suggestedModelId: pickLocalModel("gemma4-e4b", hints, "vision"),
      enableThinking: false,
      maxTokens: 0,
      kind: "vision",
    };
  }

  if (len > 14000) {
    return {
      suggestedRoute: "cloud",
      enableThinking: false,
      maxTokens: 0,
      kind: "long",
    };
  }

  if (isHardLogicPrompt(prompt)) {
    return {
      suggestedRoute: "local",
      suggestedModelId: pickLocalModel("gemma4-12b", hints, "hard"),
      enableThinking: true,
      maxTokens: 0,
      kind: "hard",
    };
  }

  return {
    suggestedRoute: "local",
    suggestedModelId: pickLocalModel("qwen3.5-9b", hints, "chat"),
    enableThinking: false,
    maxTokens: 0,
    kind: "chat",
  };
}
