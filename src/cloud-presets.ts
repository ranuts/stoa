export type CloudProviderId =
  | "openrouter"
  | "deepseek"
  | "openai"
  | "claude"
  | "grok"
  | "glm"
  | "kimi"
  | "local-gateway"
  | "custom";

export type CloudProviderCategory = "aggregator" | "official" | "coding-plan" | "local-gateway";

export interface CloudProviderPreset {
  id: CloudProviderId;
  label: string;
  labelZh?: string;
  subtitleZh?: string;
  subtitleEn?: string;
  category: CloudProviderCategory;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  keyPlaceholder: string;
  supportsOAuth?: boolean;
  allowEmptyKey?: boolean;
  isCustom?: boolean;
}

/**
 * Built-in compliant Cloud LLM provider presets:
 * - Official Aggregator with OAuth PKCE (OpenRouter)
 * - Official Pay-as-you-go APIs (DeepSeek, OpenAI, Anthropic, xAI)
 * - Official Flat-Rate Coding Plans (GLM Coding Plan, Kimi Code)
 * - Open Local Gateway bridge (Ollama, LM Studio, LiteLLM, Magpie, vLLM)
 */
export const CLOUD_PROVIDERS: CloudProviderPreset[] = [
  {
    id: "openrouter",
    label: "OpenRouter (300+ Models)",
    labelZh: "OpenRouter（一键登录 · 全网模型）",
    subtitleZh: "官方 OAuth PKCE 一键授权，合规直连 Claude / GPT / Gemini / DeepSeek",
    subtitleEn: "Official OAuth PKCE sign-in — compliant access to Claude, GPT, Gemini & DeepSeek",
    category: "aggregator",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    models: [
      "anthropic/claude-sonnet-4",
      "openai/gpt-4o",
      "google/gemini-2.5-pro",
      "deepseek/deepseek-chat-v3-0324",
    ],
    keyPlaceholder: "sk-or-v1-...",
    supportsOAuth: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    category: "official",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    keyPlaceholder: "sk-...",
  },
  {
    id: "openai",
    label: "ChatGPT (OpenAI)",
    category: "official",
    baseUrl: "https://api.openai.com",
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini", "o3-mini"],
    keyPlaceholder: "sk-proj-...",
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    category: "official",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
    models: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest"],
    keyPlaceholder: "sk-ant-...",
  },
  {
    id: "glm",
    label: "GLM Coding Plan (Zhipu)",
    labelZh: "智谱 GLM Coding Plan",
    subtitleZh: "官方编程包月套餐，高性价比高频 Agent 编码",
    subtitleEn: "Official flat-rate Coding Plan for high-frequency agentic coding",
    category: "coding-plan",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    defaultModel: "glm-4.5",
    models: ["glm-4.5", "glm-4.5-air"],
    keyPlaceholder: "your-zhipu-api-key",
  },
  {
    id: "kimi",
    label: "Kimi Code (Moonshot)",
    labelZh: "Kimi Code (月之暗面)",
    subtitleZh: "官方 Kimi 编程接口，原生支持长上下文与工具调用",
    subtitleEn: "Official Moonshot Kimi API for long-context coding & tool use",
    category: "coding-plan",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k2-0711-preview",
    models: ["kimi-k2-0711-preview", "moonshot-v1-128k"],
    keyPlaceholder: "sk-...",
  },
  {
    id: "grok",
    label: "Grok (xAI)",
    category: "official",
    baseUrl: "https://api.x.ai",
    defaultModel: "grok-3",
    models: ["grok-3", "grok-3-mini"],
    keyPlaceholder: "xai-...",
  },
  {
    id: "local-gateway",
    label: "Local Gateway (Ollama / LiteLLM / Magpie)",
    labelZh: "外部本地网关（Ollama / LiteLLM / Magpie）",
    subtitleZh: "桥接本机自建 OpenAI/Anthropic 兼容网关，API Key 可选",
    subtitleEn: "Bridge any user-hosted local gateway (Ollama, LM Studio, LiteLLM, Magpie)",
    category: "local-gateway",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "",
    models: [],
    keyPlaceholder: "(optional bearer token)",
    allowEmptyKey: true,
    isCustom: true,
  },
  {
    id: "custom",
    label: "Custom (OpenAI-Compatible)",
    labelZh: "自定义服务商 (OpenAI 兼容)",
    subtitleZh: "硅基流动 / One-API / 阿里云百炼 / 内网网关",
    subtitleEn: "SiliconFlow, One-API, DashScope, vLLM, or custom relay",
    category: "official",
    baseUrl: "https://api.siliconflow.cn/v1",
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
  const byId = (id: CloudProviderId) => CLOUD_PROVIDERS.find((p) => p.id === id) ?? CLOUD_PROVIDERS[CLOUD_PROVIDERS.length - 1];
  if (lower.includes("openrouter.ai")) return byId("openrouter");
  if (lower.includes("deepseek")) return byId("deepseek");
  if (lower.includes("openai.com")) return byId("openai");
  if (lower.includes("anthropic.com")) return byId("claude");
  if (lower.includes("bigmodel.cn")) return byId("glm");
  if (lower.includes("moonshot.cn") || lower.includes("kimi.com")) return byId("kimi");
  if (lower.includes("x.ai")) return byId("grok");
  if (lower.includes("127.0.0.1") || lower.includes("localhost")) return byId("local-gateway");
  return byId("custom");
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
