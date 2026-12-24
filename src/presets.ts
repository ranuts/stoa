import type { PresetProfile } from "./types";

export const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

export const PRESETS: PresetProfile[] = [
  {
    id: "fast-9b",
    label: "Fast 9B",
    subtitle: "Thinking OFF · 1024 cap · daily edits & code",
    enableThinking: false,
    cachePrompt: true,
    maxTokens: 1024,
    temperature: 0.3,
    systemPrompt:
      "You are a concise, accurate local assistant running offline on the user's machine. Answer directly without filler.",
  },
  {
    id: "deep-think",
    label: "Deep Think",
    subtitle: "Thinking ON · 4096 cap · debugging & math",
    enableThinking: true,
    cachePrompt: true,
    maxTokens: 4096,
    temperature: 0.6,
    systemPrompt:
      "You are a rigorous engineering assistant. Think step by step for concurrency, edge cases, and math, then provide a clean final answer.",
  },
  {
    id: "vision-4b",
    label: "Triage 4B",
    subtitle: "Thinking OFF · fast lookup & doc scan",
    enableThinking: false,
    cachePrompt: true,
    maxTokens: 1024,
    temperature: 0.2,
    systemPrompt:
      "Extract exact facts, numbers, and structure concisely from the user's input.",
  },
  {
    id: "logic-12b",
    label: "Logic 12B",
    subtitle: "Thinking OFF · 2048 cap · single-file fixes",
    enableThinking: false,
    cachePrompt: true,
    maxTokens: 2048,
    temperature: 0.3,
    systemPrompt:
      "You are a precise code and logic reviewer. Identify subtle bugs and return clean, minimal fixes.",
  },
];

export const QUICK_PROMPTS: { label: string; prompt: string }[] = [
  {
    label: "Contract Edit",
    prompt:
      "Replace EUR with USD in this sentence while keeping every other word identical: 'Invoice #4082 for 1,250 EUR is not approved for payout.'",
  },
  {
    label: "TS Race Debug",
    prompt:
      "Fix the out-of-order async race bug in a TypeScript search input handler where an older slow fetch() resolves after a newer fast fetch(). Keep the fix minimal.",
  },
  {
    label: "Spec Decode Check",
    prompt:
      "Refactor `fetchWithRetry(url, retries = 3)` in TypeScript to add optional `backoffMs = 200` with exponential backoff, preserving existing behavior.",
  },
];
