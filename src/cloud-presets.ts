export interface CloudProviderPreset {
  id: "deepseek" | "openai" | "claude" | "grok";
  label: string;
  baseUrl: string;
  model: string;
  keyPlaceholder: string;
}

/**
 * Built-in flagship Cloud LLM provider presets (OpenAI-compatible endpoints).
 */
export const CLOUD_PROVIDERS: CloudProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    keyPlaceholder: "sk-...",
  },
  {
    id: "openai",
    label: "ChatGPT",
    baseUrl: "https://api.openai.com",
    model: "gpt-4o",
    keyPlaceholder: "sk-proj-...",
  },
  {
    id: "claude",
    label: "Claude",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-20250514",
    keyPlaceholder: "sk-ant-...",
  },
  {
    id: "grok",
    label: "Grok",
    baseUrl: "https://api.x.ai",
    model: "grok-3",
    keyPlaceholder: "xai-...",
  },
];

export function detectCloudProvider(baseUrl: string): CloudProviderPreset | null {
  const lower = (baseUrl || "").toLowerCase();
  if (lower.includes("deepseek")) return CLOUD_PROVIDERS[0];
  if (lower.includes("openai.com")) return CLOUD_PROVIDERS[1];
  if (lower.includes("anthropic.com")) return CLOUD_PROVIDERS[2];
  if (lower.includes("x.ai")) return CLOUD_PROVIDERS[3];
  return null;
}
