import type {
  ModelCapabilities,
  ProviderCapabilities,
  ProviderProtocol,
} from "@stoa/core/types";
import { versionedApiBase } from "./client";

export type CloudProviderId =
  | "claude-cli"
  | "codex-cli"
  | "gemini-cli"
  | "agy-cli"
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
  /** Optional extra hostnames that map to this preset (e.g. `kimi.com` alongside `api.moonshot.cn`). */
  hostAliases?: readonly string[];
  defaultModel: string;
  /** Seed fallback models used only when live `/models` or CLI probe has not populated models yet. */
  models: string[];
  keyPlaceholder: string;
  supportsOAuth?: boolean;
  allowEmptyKey?: boolean;
  isCustom?: boolean;
  /** Declarative wire, auth, billing, browser-CORS, and STT capability descriptor. */
  capabilities: ProviderCapabilities;
}

/**
 * Built-in compliant Cloud LLM provider presets:
 * - Official CLI subprocess backends (Claude Code, Codex, Gemini CLI)
 * - Official Aggregator with OAuth PKCE (OpenRouter)
 * - Official Pay-as-you-go APIs (DeepSeek, OpenAI, Anthropic, Google Gemini, xAI)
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
    capabilities: {
      protocol: "cli",
      authScheme: "cli-session",
      billingModel: "subscription",
    },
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
    capabilities: {
      protocol: "cli",
      authScheme: "cli-session",
      billingModel: "subscription",
    },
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
    models: ["auto", "gemini-2.5-pro", "gemini-2.5-flash"],
    keyPlaceholder: "(uses local `gemini` CLI login session)",
    allowEmptyKey: true,
    capabilities: {
      protocol: "cli",
      authScheme: "cli-session",
      billingModel: "subscription",
    },
  },
  {
    id: "agy-cli",
    label: "Antigravity CLI (Subscription)",
    labelZh: "Antigravity CLI（官方订阅）",
    subtitleZh: "直接调用本机官方 agy CLI 子进程，零 Token 提取，动态拉取本机可用 Gemini / Claude 模型",
    subtitleEn: "Spawns your local official `agy` CLI binary — dynamically discovers available Gemini & Claude models without touching tokens",
    category: "cli-agent",
    baseUrl: "cli://agy",
    defaultModel: "gemini-4-neon-high",
    models: ["gemini-4-neon-high", "gemini-4-carbon-high", "claude-sonnet-5-5-high"],
    keyPlaceholder: "(uses local `agy login` session)",
    allowEmptyKey: true,
    capabilities: {
      protocol: "cli",
      authScheme: "cli-session",
      billingModel: "subscription",
    },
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
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
      browserDirect: true,
      browserCorsNoteZh: "推荐 · 原生支持浏览器 CORS 与官方 OAuth 一键登录，300+ 模型即开即用",
      browserCorsNoteEn: "Recommended · Native browser CORS & 1-click OAuth PKCE with 300+ models",
      supportsOAuth: true,
      supportsPromptCache: true,
      supportsOpenAiCacheControl: true,
    },
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    category: "official",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    keyPlaceholder: "sk-...",
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
      browserDirect: true,
      browserCorsNoteZh: "浏览器直连 DeepSeek，并显示思考过程",
      browserCorsNoteEn: "Direct browser connection to DeepSeek, with its reasoning shown",
      requiresReasoningReplay: true,
    },
  },
  {
    id: "openai",
    label: "ChatGPT (OpenAI)",
    category: "official",
    baseUrl: "https://api.openai.com",
    defaultModel: "gpt-6.2-sol",
    models: ["gpt-6.2-sol", "gpt-6.3-astra"],
    keyPlaceholder: "sk-proj-...",
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
      browserDirect: true,
      browserCorsNoteZh: "浏览器直连 OpenAI 官方接口（密钥仅存本机浏览器）",
      browserCorsNoteEn: "Direct browser connection to OpenAI API (key stays in your browser)",
      stt: { endpointPath: "/audio/transcriptions", model: "whisper-1" },
    },
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    category: "official",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-6",
    models: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"],
    keyPlaceholder: "sk-ant-...",
    capabilities: {
      protocol: "anthropic",
      authScheme: "anthropic-key",
      billingModel: "per-token",
      browserDirect: true,
      browserCorsNoteZh: "启用 Anthropic 官方浏览器直连头，零中转直连 Claude",
      browserCorsNoteEn: "Direct browser access to Claude via Anthropic CORS header",
      supportsPromptCache: true,
      extraHeaders: { "anthropic-version": "2023-06-01" },
    },
  },
  {
    id: "gemini",
    label: "Google Gemini",
    category: "official",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    keyPlaceholder: "AIza...",
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
      browserDirect: true,
      browserCorsNoteZh: "通过 Gemini OpenAI 兼容端点浏览器直连",
      browserCorsNoteEn: "Direct browser connection via Gemini OpenAI-compatible endpoint",
    },
  },
  {
    id: "glm",
    label: "GLM Coding Plan (Zhipu)",
    labelZh: "智谱 GLM Coding Plan",
    subtitleZh: "官方编程包月套餐，高性价比高频 Agent 编码",
    subtitleEn: "Official flat-rate Coding Plan for high-frequency agentic coding",
    category: "coding-plan",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    hostAliases: ["bigmodel.cn"],
    defaultModel: "glm-5.4",
    models: ["glm-5.4", "glm-5.3-flash"],
    keyPlaceholder: "your-zhipu-api-key",
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
    },
  },
  {
    id: "kimi",
    label: "Kimi Code (Moonshot)",
    labelZh: "Kimi Code (月之暗面)",
    subtitleZh: "官方 Kimi 编程接口，原生支持长上下文与工具调用",
    subtitleEn: "Official Moonshot Kimi API for long-context coding & tool use",
    category: "coding-plan",
    baseUrl: "https://api.moonshot.cn/v1",
    hostAliases: ["moonshot.cn", "kimi.com"],
    defaultModel: "kimi-k3.1-pro",
    models: ["kimi-k3.1-pro", "kimi-k3"],
    keyPlaceholder: "sk-...",
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
    },
  },
  {
    id: "grok",
    label: "Grok (xAI)",
    category: "official",
    baseUrl: "https://api.x.ai",
    defaultModel: "grok-4.7",
    models: ["grok-4.7"],
    keyPlaceholder: "xai-...",
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
    },
  },
  {
    id: "local-gateway",
    label: "Local Gateway (Ollama / LiteLLM / Magpie)",
    labelZh: "外部本地网关（Ollama / LiteLLM / Magpie）",
    subtitleZh: "桥接本机自建 OpenAI/Anthropic 兼容网关，API Key 可选",
    subtitleEn: "Bridge any user-hosted local gateway (Ollama, LM Studio, LiteLLM, Magpie)",
    category: "local-gateway",
    baseUrl: "http://127.0.0.1:11434/v1",
    hostAliases: ["127.0.0.1", "localhost"],
    defaultModel: "",
    models: [],
    keyPlaceholder: "(optional bearer token)",
    allowEmptyKey: true,
    isCustom: true,
    capabilities: {
      protocol: "openai",
      authScheme: "none",
      billingModel: "local",
    },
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
    capabilities: {
      protocol: "openai",
      authScheme: "bearer",
      billingModel: "per-token",
      browserDirect: true,
      browserCorsNoteZh: "任意支持 CORS 的 OpenAI 兼容端点（如自建网关 / SiliconFlow / Together）",
      browserCorsNoteEn: "Any CORS-enabled OpenAI-compatible endpoint",
    },
  },
];

/** The cloud model used until the user picks one. */
export const DEFAULT_CLOUD = {
  baseUrl: CLOUD_PROVIDERS.find((p) => p.id === "deepseek")!.baseUrl,
  model: CLOUD_PROVIDERS.find((p) => p.id === "deepseek")!.defaultModel,
};

const MAX_QUICK_MODELS = 8;

/** The few models of a provider worth a place in a short list: the one in use, then the known ones. */
export function quickModels(prov: CloudProviderPreset, fetched?: string[], current?: string): string[] {
  const all = fetched?.length ? fetched : prov.models;
  const known = prov.models.filter((m) => all.includes(m));
  return [...new Set([...(current ? [current] : []), ...known, ...all])].slice(0, MAX_QUICK_MODELS);
}

function extractHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function hostMatches(candidateHost: string, targetHost: string): boolean {
  if (!candidateHost || !targetHost) return false;
  return candidateHost === targetHost || candidateHost.endsWith(`.${targetHost}`);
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
  // 1. Match `cli://` schemes declaratively from preset `baseUrl`
  if (lower.startsWith("cli://")) {
    for (const p of CLOUD_PROVIDERS) {
      const pBase = p.baseUrl.toLowerCase();
      if (pBase.startsWith("cli://") && (lower === pBase || lower.startsWith(`${pBase}/`))) {
        return p;
      }
    }
  }
  // 2. Match HTTP(S) hostnames declaratively from preset `baseUrl` + `hostAliases`
  const host = extractHost(lower);
  if (host) {
    for (const p of CLOUD_PROVIDERS) {
      if (p.id === "custom") continue;
      const presetHost = extractHost(p.baseUrl);
      if (presetHost && hostMatches(host, presetHost)) return p;
      if (p.hostAliases?.some((alias) => hostMatches(host, alias.toLowerCase()))) return p;
    }
  }
  return CLOUD_PROVIDERS.find((p) => p.id === "custom") ?? CLOUD_PROVIDERS[CLOUD_PROVIDERS.length - 1];
}

const DEFAULT_OPENAI_CAPABILITIES: ProviderCapabilities = {
  protocol: "openai",
  authScheme: "bearer",
  billingModel: "per-token",
};

const DEFAULT_ANTHROPIC_CAPABILITIES: ProviderCapabilities = {
  protocol: "anthropic",
  authScheme: "anthropic-key",
  billingModel: "per-token",
  supportsPromptCache: true,
  extraHeaders: { "anthropic-version": "2023-06-01" },
};

/**
 * Resolves effective wire/auth/billing capabilities for any endpoint URL.
 * Explicit `protocol` overrides always take precedence so custom Anthropic-compatible
 * or OpenAI-compatible proxies work without relying on hostname matching.
 */
export function resolveProviderCapabilities(
  baseUrl: string,
  opts?: {
    protocol?: ProviderProtocol;
    capabilities?: Partial<ProviderCapabilities>;
    customUrls?: Record<string, string>;
  },
): ProviderCapabilities {
  const preset = detectCloudProvider(baseUrl, opts?.customUrls);
  const baseCaps = preset?.capabilities ?? DEFAULT_OPENAI_CAPABILITIES;
  const protocol = opts?.capabilities?.protocol ?? opts?.protocol ?? baseCaps.protocol;
  const protoDefaults =
    protocol === "anthropic"
      ? DEFAULT_ANTHROPIC_CAPABILITIES
      : protocol === "cli"
        ? { protocol: "cli" as const, authScheme: "cli-session" as const, billingModel: "subscription" as const }
        : DEFAULT_OPENAI_CAPABILITIES;
  return {
    ...protoDefaults,
    ...(protocol === baseCaps.protocol ? baseCaps : {}),
    ...opts?.capabilities,
    protocol,
  };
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

interface RawRemoteModelEntry {
  id?: string;
  name?: string;
  display_name?: string;
  context_length?: number;
  max_context_length?: number;
  architecture?: {
    modality?: string;
    input_modalities?: string[];
    output_modalities?: string[];
  };
}

const NON_CHAT_MODEL_RE = /embedding|whisper|tts|dall-e|moderation/i;

function parseRemoteModelCapabilities(entry: RawRemoteModelEntry): ModelCapabilities | null {
  const id = (entry.id ?? "").trim();
  if (!id) return null;
  const outputMods = entry.architecture?.output_modalities;
  if (Array.isArray(outputMods) && outputMods.length > 0 && !outputMods.includes("text")) {
    return null;
  }
  if (!outputMods && NON_CHAT_MODEL_RE.test(id)) {
    return null;
  }
  const modalities: Array<"text" | "vision" | "audio"> = ["text"];
  const inputMods = entry.architecture?.input_modalities;
  const modalityStr = entry.architecture?.modality?.toLowerCase() ?? "";
  if (
    (Array.isArray(inputMods) && inputMods.includes("image")) ||
    modalityStr.includes("image")
  ) {
    modalities.push("vision");
  }
  if (
    (Array.isArray(inputMods) && inputMods.includes("audio")) ||
    modalityStr.includes("audio")
  ) {
    modalities.push("audio");
  }
  const maxContextTokens =
    typeof entry.context_length === "number"
      ? entry.context_length
      : typeof entry.max_context_length === "number"
        ? entry.max_context_length
        : undefined;
  return {
    id,
    name: entry.display_name || entry.name || undefined,
    modalities,
    maxContextTokens,
  };
}

/**
 * Validates an API key and fetches live available model IDs + capability metadata
 * via the provider's `/models` endpoint (or an injected CLI probe for `cli://` URLs).
 */
export async function fetchProviderModels(
  baseUrl: string,
  apiKey: string,
  opts?: {
    protocol?: ProviderProtocol;
    extraHeaders?: Record<string, string>;
    cliModelProbe?: (baseUrl: string) => Promise<string[]>;
  },
): Promise<{
  ok: boolean;
  models: string[];
  modelCapabilities?: ModelCapabilities[];
  error?: string;
}> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (clean.toLowerCase().startsWith("cli://")) {
    if (opts?.cliModelProbe) {
      const live = await opts.cliModelProbe(clean).catch(() => []);
      if (live.length > 0) return { ok: true, models: live };
    }
    const preset = detectCloudProvider(clean);
    return { ok: true, models: preset?.models ?? [] };
  }
  const caps = resolveProviderCapabilities(clean, { protocol: opts?.protocol });
  const isAnthropic = caps.protocol === "anthropic";
  const endpoint = (() => {
    const base = versionedApiBase(clean);
    try {
      const u = new URL(base);
      u.pathname = `${u.pathname.replace(/\/+$/, "")}/models`;
      if (isAnthropic && !u.searchParams.has("limit")) u.searchParams.set("limit", "1000");
      return u.toString();
    } catch {
      return `${base}/models${isAnthropic ? "?limit=1000" : ""}`;
    }
  })();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...caps.extraHeaders,
      ...opts?.extraHeaders,
    };
    if (caps.authScheme === "anthropic-key") {
      headers["x-api-key"] = apiKey.trim();
      if (!headers["anthropic-version"]) headers["anthropic-version"] = "2023-06-01";
    } else if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const res = await fetch(endpoint, { headers, signal: ctrl.signal });
    if (!res.ok) {
      return { ok: false, models: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { data?: RawRemoteModelEntry[] };
    const parsedCaps = (data.data ?? [])
      .map(parseRemoteModelCapabilities)
      .filter((m): m is ModelCapabilities => m !== null);
    return {
      ok: true,
      models: parsedCaps.map((m) => m.id),
      modelCapabilities: parsedCaps,
    };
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
