import type { RouteTarget } from "./types";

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

/**
 * Zero-latency heuristic router that selects optimal Thinking budget and
 * recommends model/route switches based on prompt shape and attachments.
 */
export function recommendRoute(prompt: string, hasImages: boolean): RouteAdvice {
  const len = prompt.length;

  if (hasImages) {
    return {
      suggestedRoute: "local",
      suggestedModelId: "gemma4-e4b",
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
      suggestedModelId: "gemma4-12b",
      enableThinking: true,
      maxTokens: 0,
      kind: "hard",
    };
  }

  return {
    suggestedRoute: "local",
    suggestedModelId: "qwen3.5-9b",
    enableThinking: false,
    maxTokens: 0,
    kind: "chat",
  };
}
