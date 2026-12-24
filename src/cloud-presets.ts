export type CloudProviderId = "deepseek" | "openai" | "claude" | "grok" | "custom";

export interface CloudProviderPreset {
  id: CloudProviderId;
  label: string;
  labelZh?: string;
  subtitleZh?: string;
  subtitleEn?: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  keyPlaceholder: string;
  isCustom?: boolean;
}

/**
 * Built-in flagship Cloud LLM provider presets + Custom OpenAI-Compatible endpoint.
 * Users configure an API key (and optional custom Base URL) per provider first,
 * then pick, fetch, or manually add model IDs.
 */
export const CLOUD_PROVIDERS: CloudProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    keyPlaceholder: "sk-...",
  },
  {
    id: "openai",
    label: "ChatGPT (OpenAI)",
    baseUrl: "https://api.openai.com",
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini", "o3-mini"],
    keyPlaceholder: "sk-proj-...",
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
    models: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest"],
    keyPlaceholder: "sk-ant-...",
  },
  {
    id: "grok",
    label: "Grok (xAI)",
    baseUrl: "https://api.x.ai",
    defaultModel: "grok-3",
    models: ["grok-3", "grok-3-mini"],
    keyPlaceholder: "xai-...",
  },
  {
    id: "custom",
    label: "Custom (OpenAI-Compatible)",
    labelZh: "自定义服务商 (OpenAI 兼容)",
    subtitleZh: "OpenRouter / 硅基流动 / One-API / Ollama / 内网网关",
    subtitleEn: "OpenRouter, SiliconFlow, One-API, vLLM, or custom relay",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "",
    models: [],
    keyPlaceholder: "sk-...",
    isCustom: true,
  },
];

export function detectCloudProvider(
  baseUrl: string,
  customUrls?: Record<string, string>,
): CloudProviderPreset | null {
  const lower = (baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!lower) return null;
  if (customUrls) {
    for (const p of CLOUD_PROVIDERS) {
      const ov = customUrls[p.id]?.trim().replace(/\/+$/, "").toLowerCase();
      if (ov && (lower === ov || lower.startsWith(ov))) return p;
    }
  }
  if (lower.includes("deepseek")) return CLOUD_PROVIDERS[0];
  if (lower.includes("openai.com")) return CLOUD_PROVIDERS[1];
  if (lower.includes("anthropic.com")) return CLOUD_PROVIDERS[2];
  if (lower.includes("x.ai")) return CLOUD_PROVIDERS[3];
  return CLOUD_PROVIDERS[4];
}

/**
 * Validates an API key and fetches live available model IDs via GET /v1/models.
 */
export async function fetchProviderModels(
  baseUrl: string,
  apiKey: string,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  const isAnthropic = clean.toLowerCase().includes("anthropic.com");
  const endpoint = clean.endsWith("/v1") ? `${clean}/models` : `${clean}/v1/models`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (isAnthropic) {
      headers["x-api-key"] = apiKey.trim();
      headers["anthropic-version"] = "2023-06-01";
    } else if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const res = await fetch(endpoint, { headers, signal: ctrl.signal });
    if (!res.ok) {
      return { ok: false, models: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (data.data ?? [])
      .map((m) => m.id ?? "")
      .filter((id) => Boolean(id) && !/embedding|whisper|tts|dall-e|moderation/i.test(id))
      .slice(0, 16);
    return { ok: true, models: ids };
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
