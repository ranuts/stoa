import { versionedApiBase } from "./client";

export type CloudProviderId =
  | "claude-cli"
  | "codex-cli"
  | "gemini-cli"
  | "openrouter"
  | "deepseek"
  | "openai"
  | "claude"
  | "gemini"
  | "grok"
  | "glm"
  | "kimi"
  | "local-gateway"
  | "custom";

export type CloudProviderCategory =
  | "cli-agent"
  | "aggregator"
  | "official"
  | "coding-plan"
  | "local-gateway";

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
    id: "claude-cli",
    label: "Claude Code CLI (Subscription)",
    labelZh: "Claude Code CLI（官方订阅）",
    subtitleZh: "直接调用本机官方 claude CLI 子进程，零 Token 提取，安全使用 Claude Pro/Max 订阅",
    subtitleEn: "Spawns your local official `claude` CLI binary — uses Claude Pro/Max subscription without touching OAuth tokens",
    category: "cli-agent",
    baseUrl: "cli://claude",
    defaultModel: "sonnet",
    models: ["sonnet", "opus", "haiku"],
    keyPlaceholder: "(uses local `claude login` session)",
    allowEmptyKey: true,
  },
  {
    id: "codex-cli",
    label: "OpenAI Codex CLI (Subscription)",
    labelZh: "OpenAI Codex CLI（官方订阅）",
    subtitleZh: "直接调用本机官方 codex exec 子进程，零 Token 提取，安全使用 ChatGPT Plus/Pro 订阅",
    subtitleEn: "Spawns your local official `codex exec` binary — uses ChatGPT Plus/Pro subscription without touching OAuth tokens",
    category: "cli-agent",
    baseUrl: "cli://codex",
    defaultModel: "gpt-5.4",
    models: ["gpt-5.4", "gpt-5.3-codex", "o3"],
    keyPlaceholder: "(uses local `codex login` session)",
    allowEmptyKey: true,
  },
  {
    id: "gemini-cli",
    label: "Google Gemini CLI (Subscription)",
    labelZh: "Google Gemini CLI（官方订阅）",
    subtitleZh: "直接调用本机官方 gemini CLI 子进程，零 Token 提取，安全使用 Google 订阅额度",
    subtitleEn: "Spawns your local official `gemini` CLI binary — uses your Google subscription without touching OAuth tokens",
    category: "cli-agent",
    baseUrl: "cli://gemini",
    defaultModel: "auto",
    models: [
      "auto",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
    ],
    keyPlaceholder: "(uses local `gemini` CLI login session)",
    allowEmptyKey: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter (300+ Models)",
    labelZh: "OpenRouter（一键登录 · 全网模型）",
    subtitleZh: "官方 OAuth PKCE 一键授权，合规直连 Claude / GPT / Gemini / DeepSeek",
    subtitleEn: "Official OAuth PKCE sign-in — compliant access to Claude, GPT, Gemini & DeepSeek",
    category: "aggregator",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-5.6",
    models: [
      "anthropic/claude-sonnet-5.6",
      "openai/gpt-6.2-sol",
      "google/gemini-4-carbon",
      "deepseek/deepseek-v4-pro-0813",
    ],
    keyPlaceholder: "sk-or-v1-...",
    supportsOAuth: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    category: "official",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    keyPlaceholder: "sk-...",
  },
  {
    id: "openai",
    label: "ChatGPT (OpenAI)",
    category: "official",
    baseUrl: "https://api.openai.com",
    defaultModel: "gpt-6.2-sol",
    models: ["gpt-6.2-sol", "gpt-6.3-astra"],
    keyPlaceholder: "sk-proj-...",
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    category: "official",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-6",
    models: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"],
    keyPlaceholder: "sk-ant-...",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    category: "official",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    keyPlaceholder: "AIza...",
  },
  {
    id: "glm",
    label: "GLM Coding Plan (Zhipu)",
    labelZh: "智谱 GLM Coding Plan",
    subtitleZh: "官方编程包月套餐，高性价比高频 Agent 编码",
    subtitleEn: "Official flat-rate Coding Plan for high-frequency agentic coding",
    category: "coding-plan",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    defaultModel: "glm-5.4",
    models: ["glm-5.4", "glm-5.3-flash"],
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
    defaultModel: "kimi-k3.1-pro",
    models: ["kimi-k3.1-pro", "kimi-k3"],
    keyPlaceholder: "sk-...",
  },
  {
    id: "grok",
    label: "Grok (xAI)",
    category: "official",
    baseUrl: "https://api.x.ai",
    defaultModel: "grok-4.7",
    models: ["grok-4.7"],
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

/** The cloud model used until the user picks one. */
export const DEFAULT_CLOUD = { baseUrl: "https://api.deepseek.com", model: "deepseek-flash" };

const MAX_QUICK_MODELS = 8;

/** The few models of a provider worth a place in a short list: the one in use, then the known ones. */
export function quickModels(prov: CloudProviderPreset, fetched?: string[], current?: string): string[] {
  const all = fetched?.length ? fetched : prov.models;
  const known = prov.models.filter((m) => all.includes(m));
  return [...new Set([...(current ? [current] : []), ...known, ...all])].slice(0, MAX_QUICK_MODELS);
}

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
  if (lower === "cli://claude" || lower.startsWith("cli://claude/")) return byId("claude-cli");
  if (lower === "cli://codex" || lower.startsWith("cli://codex/")) return byId("codex-cli");
  if (lower === "cli://gemini" || lower.startsWith("cli://gemini/")) return byId("gemini-cli");
  if (lower.includes("openrouter.ai")) return byId("openrouter");
  if (lower.includes("deepseek")) return byId("deepseek");
  if (lower.includes("openai.com")) return byId("openai");
  if (lower.includes("anthropic.com")) return byId("claude");
  if (lower.includes("generativelanguage.googleapis.com")) return byId("gemini");
  if (lower.includes("bigmodel.cn")) return byId("glm");
  if (lower.includes("moonshot.cn") || lower.includes("kimi.com")) return byId("kimi");
  if (lower.includes("x.ai")) return byId("grok");
  if (lower.includes("127.0.0.1") || lower.includes("localhost")) return byId("local-gateway");
  return byId("custom");
}

/**
 * Single source of truth for whether a CloudConfig is ready to execute
 * (supports API-key providers, keyless `cli://` subprocess backends, and
 * localhost gateways with `allowEmptyKey`).
 */
export function isCloudConfigReady(
  cloudConfig: { baseUrl: string; apiKey: string; model?: string },
  providerUrls?: Record<string, string>,
): boolean {
  const baseUrl = (cloudConfig.baseUrl || "").trim();
  if (!baseUrl) return false;
  if ((cloudConfig.apiKey || "").trim().length > 0) return true;
  if (baseUrl.toLowerCase().startsWith("cli://")) return true;
  const prov = detectCloudProvider(baseUrl, providerUrls);
  if (prov?.allowEmptyKey) {
    return Boolean(providerUrls?.[prov.id]?.trim() || baseUrl);
  }
  return false;
}

/**
 * Validates an API key and fetches live available model IDs via the provider's `/models` endpoint.
 */
export async function fetchProviderModels(
  baseUrl: string,
  apiKey: string,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (clean.toLowerCase().startsWith("cli://")) {
    const preset = detectCloudProvider(clean);
    return { ok: true, models: preset?.models ?? [] };
  }
  const isAnthropic = clean.toLowerCase().includes("anthropic.com");
  const endpoint = `${versionedApiBase(clean)}/models${isAnthropic ? "?limit=1000" : ""}`;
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
      .filter((id) => Boolean(id) && !/embedding|whisper|tts|dall-e|moderation/i.test(id));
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
