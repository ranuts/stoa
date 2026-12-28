import type { PresetProfile } from "@stoa/core/types";

export const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

export const PRESETS: PresetProfile[] = [
  {
    id: "fast-9b",
    label: "Fast 9B",
    subtitle: "Thinking OFF · Auto length · daily chat & code",
    enableThinking: false,
    reasoningEffort: "none",
    cachePrompt: true,
    maxTokens: 0,
    temperature: 0.3,
    minP: 0.05,
    repeatPenalty: 1.05,
    presencePenalty: 0.1,
    systemPrompt:
      "You are a concise, accurate local assistant running offline on the user's machine. Answer directly without filler.",
  },
  {
    id: "deep-think",
    label: "Deep Think",
    subtitle: "Thinking ON · Auto length · debugging & math",
    enableThinking: true,
    reasoningEffort: "high",
    cachePrompt: true,
    maxTokens: 0,
    temperature: 0.6,
    minP: 0.05,
    repeatPenalty: 1.05,
    presencePenalty: 0.15,
    systemPrompt:
      "You are a rigorous engineering assistant. Think step by step for concurrency, edge cases, and math, then provide a clean final answer.",
  },
  {
    id: "vision-4b",
    label: "Triage 4B",
    subtitle: "Thinking OFF · fast lookup & doc scan",
    enableThinking: false,
    reasoningEffort: "none",
    cachePrompt: true,
    maxTokens: 0,
    temperature: 0.2,
    minP: 0.05,
    repeatPenalty: 1.06,
    presencePenalty: 0.1,
    systemPrompt:
      "Extract exact facts, numbers, and structure concisely from the user's input.",
  },
  {
    id: "logic-12b",
    label: "Logic 12B",
    subtitle: "Thinking OFF · Auto length · single-file fixes",
    enableThinking: false,
    reasoningEffort: "low",
    cachePrompt: true,
    maxTokens: 0,
    temperature: 0.3,
    minP: 0.05,
    repeatPenalty: 1.06,
    presencePenalty: 0.12,
    systemPrompt:
      "You are a precise code and logic reviewer. Identify subtle bugs and return clean, minimal fixes.",
  },
];
