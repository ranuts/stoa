import type { RouteTarget } from "./types";

export interface RouteAdvice {
  suggestedRoute: RouteTarget;
  suggestedModelId?: string;
  enableThinking: boolean;
  maxTokens: number;
  reason: string;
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
      reason: "Image attached -> Gemma4-E4B (2.7s offline vision)",
    };
  }

  if (len > 14000) {
    return {
      suggestedRoute: "cloud",
      enableThinking: false,
      maxTokens: 0,
      reason: "Very long multi-file input (>14K chars) -> Cloud or RAG recommended",
    };
  }

  if (isHardLogicPrompt(prompt)) {
    return {
      suggestedRoute: "local",
      suggestedModelId: "gemma4-12b",
      enableThinking: true,
      maxTokens: 0,
      reason: "Debugging / concurrency / math -> Thinking ON (Auto) or 12B",
    };
  }

  return {
    suggestedRoute: "local",
    suggestedModelId: "qwen3.5-9b",
    enableThinking: false,
    maxTokens: 0,
    reason: "Standard edit / chat -> Fast 9B (Thinking OFF + N-gram)",
  };
}
