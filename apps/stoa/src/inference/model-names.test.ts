import { expect, test } from "nsh/test";
import { friendlyModelName } from "./model-names";

test("model ids read as the names people know", () => {
  const names: Record<string, string> = {
    "claude-sonnet-4-5-20250929": "Claude Sonnet 4.5",
    "claude-sonnet-4-20250514": "Claude Sonnet 4",
    "claude-3-7-sonnet-latest": "Claude 3.7 Sonnet",
    "anthropic/claude-sonnet-4": "Claude Sonnet 4",
    sonnet: "Claude Sonnet",
    "gpt-4o": "GPT-4o",
    "gpt-4o-mini": "GPT-4o mini",
    "gpt-4o-2024-08-06": "GPT-4o",
    "gpt-5.3-codex": "GPT-5.3 Codex",
    "gemini-2.5-pro": "Gemini 2.5 Pro",
    "google/gemini-2.5-flash": "Gemini 2.5 Flash",
    "deepseek-chat": "DeepSeek Chat",
    "deepseek-v3.2": "DeepSeek V3.2",
    "grok-3-mini": "Grok 3 Mini",
    "glm-4.5-air": "GLM-4.5 Air",
    "kimi-k2-0711-preview": "Kimi K2 0711 Preview",
  };
  for (const [id, name] of Object.entries(names)) expect(friendlyModelName(id)).toBe(name);
});

test("names that are already friendly, and ids nobody knows, stay as they are", () => {
  const same = [
    "Claude Sonnet 4.5", "GPT-4o mini", "Gemini 2.5 Pro", "GLM-4.5 Air",
    "Qwen3.5-9B", "Gemma4-26B-A4B", "DeepSeek-R1-Distill",
    "o3-mini", "gpt-oss-20b", "my-company/house-model", "claude", "constructor-x", "fake-model", "",
  ];
  for (const name of same) expect(friendlyModelName(name)).toBe(name);
});
