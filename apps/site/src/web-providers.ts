import type { ChatMessage, ImageAttachment } from "@stoa/core/types";
import { configureDeclinedParamStore, streamChat } from "@stoa/inference/client";
import { CLOUD_PROVIDERS, type CloudProviderId } from "@stoa/inference/cloud-presets";
import {
  buildOpenRouterAuthUrl,
  createOpenRouterPkceChallenge,
  exchangeOpenRouterPkceCode,
} from "@stoa/inference/openrouter-oauth";

export type WebProviderId =
  | "openrouter"
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "custom";

export interface WebProviderPreset {
  id: WebProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  models: readonly string[];
  keyPlaceholder: string;
  protocol: "openai" | "anthropic";
  corsNoteZh?: string;
  corsNoteEn?: string;
  supportsOAuth?: boolean;
}

const WEB_PROVIDER_ORDER: readonly WebProviderId[] = [
  "openrouter",
  "openai",
  "anthropic",
  "gemini",
  "deepseek",
  "custom",
];

function toWebProviderId(id: CloudProviderId): WebProviderId | null {
  if (id === "claude") return "anthropic";
  if (
    id === "openrouter" ||
    id === "openai" ||
    id === "gemini" ||
    id === "deepseek" ||
    id === "custom"
  ) {
    return id;
  }
  return null;
}

function webLabelFor(id: WebProviderId, fallback: string): string {
  if (id === "openrouter") return "OpenRouter";
  if (id === "openai") return "OpenAI";
  if (id === "anthropic") return "Anthropic";
  if (id === "custom") return "Custom OpenAI API";
  return fallback;
}

/**
 * Browser-direct providers derived declaratively from `@stoa/inference/cloud-presets`
 * (`capabilities.browserDirect === true`), keeping a single catalog source of truth.
 */
export const WEB_PROVIDERS: readonly WebProviderPreset[] = CLOUD_PROVIDERS.filter(
  (p) => p.capabilities.browserDirect === true,
)
  .map((p): WebProviderPreset | null => {
    const webId = toWebProviderId(p.id);
    if (!webId) return null;
    return {
      id: webId,
      label: webLabelFor(webId, p.label),
      baseUrl: webId === "custom" ? "" : p.baseUrl,
      defaultModel: p.defaultModel,
      models: p.models,
      keyPlaceholder: p.keyPlaceholder,
      protocol: p.capabilities.protocol === "anthropic" ? "anthropic" : "openai",
      corsNoteZh: p.capabilities.browserCorsNoteZh,
      corsNoteEn: p.capabilities.browserCorsNoteEn,
      supportsOAuth: p.capabilities.supportsOAuth,
    };
  })
  .filter((p): p is WebProviderPreset => p !== null)
  .sort((a, b) => WEB_PROVIDER_ORDER.indexOf(a.id) - WEB_PROVIDER_ORDER.indexOf(b.id));

export interface WebSettings {
  providerId: WebProviderId;
  model: string;
  /** Last selected model per provider so switching providers preserves prior choices. */
  providerModels?: Partial<Record<WebProviderId, string>>;
  keys: Partial<Record<WebProviderId, string>>;
  /** "session" keeps API keys in sessionStorage only. */
  keyStorage: "local" | "session";
  customBaseUrl: string;
  customModel: string;
  systemPrompt: string;
  /** null leaves it to the model. */
  temperature: number | null;
  /** Enables reasoning / thinking blocks for models that support them. */
  enableThinking?: boolean;
}

export interface WebAttachment {
  id: string;
  name: string;
  kind: "image" | "text";
  dataUrl?: string;
  textContent?: string;
  size: number;
}

export interface WebMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  attachments?: WebAttachment[];
  model?: string;
  isPreview?: boolean;
  error?: string;
  /** Why the answer is incomplete, when it is. */
  incomplete?: "cut-off" | "refused";
  /** Set while a tab writes this answer. One that was closed or crashed no longer renews `writtenAt`. */
  isWriting?: boolean;
  writtenAt?: number;
  createdAt: number;
}

export interface WebThread {
  id: string;
  title: string;
  /** When the user renamed it. */
  titledAt?: number;
  messages: WebMessage[];
  /** Ids of answers that a new answer took the place of. */
  replaced?: string[];
  createdAt: number;
  updatedAt: number;
}

export function getProviderPreset(id: WebProviderId): WebProviderPreset {
  return WEB_PROVIDERS.find((p) => p.id === id) ?? WEB_PROVIDERS[0];
}

export function defaultWebSettings(): WebSettings {
  return {
    providerId: "openrouter",
    model: WEB_PROVIDERS[0].defaultModel,
    keys: {},
    keyStorage: "local",
    customBaseUrl: "",
    customModel: "",
    systemPrompt: "",
    temperature: null,
  };
}

export function isValidHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function isWebConfigured(settings: WebSettings): boolean {
  const key = (settings.keys[settings.providerId] ?? "").trim();
  if (settings.providerId === "custom") {
    return Boolean(isValidHttpUrl(settings.customBaseUrl) && settings.customModel.trim());
  }
  return Boolean(key);
}

function activeModel(settings: WebSettings): string {
  if (settings.providerId === "custom") return settings.customModel.trim();
  return settings.model || getProviderPreset(settings.providerId).defaultModel;
}

export function getActiveEndpointLabel(settings: WebSettings, lang: "zh" | "en"): {
  label: string;
  tone: "ready" | "preview";
} {
  if (isWebConfigured(settings)) {
    const model = activeModel(settings);
    const shortModel = model.includes("/") ? model.split("/").pop() ?? model : model;
    return { label: shortModel, tone: "ready" };
  }
  return {
    label: lang === "zh" ? "预览模式 · 配置 API" : "Preview · Add API Key",
    tone: "preview",
  };
}

const OAUTH_VERIFIER_KEY = "stoa.or.pkce";
const OAUTH_STATE_KEY = "stoa.or.state";

/**
 * Start OpenRouter OAuth PKCE right inside the browser via shared `@stoa/inference/openrouter-oauth`.
 */
export async function startOpenRouterOAuth(): Promise<void> {
  const { verifier, challenge, state } = await createOpenRouterPkceChallenge();
  try {
    sessionStorage.setItem(OAUTH_VERIFIER_KEY, verifier);
    sessionStorage.setItem(OAUTH_STATE_KEY, state);
  } catch {
    throw new Error("Browser storage is unavailable in this context; cannot start OpenRouter sign-in.");
  }
  const callbackUrl = `${window.location.origin}/?state=${state}`;
  window.location.assign(buildOpenRouterAuthUrl(callbackUrl, challenge));
}

export async function completeOpenRouterOAuthIfPresent(): Promise<string | null> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (!code) return null;
  let verifier: string | null = null;
  let state: string | null = null;
  try {
    verifier = sessionStorage.getItem(OAUTH_VERIFIER_KEY);
    state = sessionStorage.getItem(OAUTH_STATE_KEY);
    sessionStorage.removeItem(OAUTH_VERIFIER_KEY);
    sessionStorage.removeItem(OAUTH_STATE_KEY);
  } catch {
    verifier = null;
    state = null;
  }
  // Clean `?code=...&state=...` from URL bar without reload
  const cleanUrl = `${window.location.pathname}${window.location.hash}`;
  window.history.replaceState({}, "", cleanUrl);
  if (!verifier || !state || params.get("state") !== state) {
    throw new Error("OpenRouter sign-in was not started in this tab. Please try again.");
  }
  return await exchangeOpenRouterPkceCode(code, verifier);
}

const DECLINED_PARAMS_KEY = "stoa.web.declined_params.v1";
let hasBrowserLocalStorage = false;
try {
  hasBrowserLocalStorage = typeof localStorage !== "undefined";
} catch {
  hasBrowserLocalStorage = false;
}
if (hasBrowserLocalStorage) {
  configureDeclinedParamStore({
    load: () => {
      try {
        const raw = localStorage.getItem(DECLINED_PARAMS_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, string[]>)
          : null;
      } catch {
        return null;
      }
    },
    save: (snapshot) => {
      try {
        localStorage.setItem(DECLINED_PARAMS_KEY, JSON.stringify(snapshot));
      } catch {
        // ignore quota errors
      }
    },
  });
}

export interface StreamCallbacks {
  onDelta: (text: string) => void;
  onReasoning?: (text: string) => void;
}

/** Undefined when the model finished its answer. */
export type Incomplete = WebMessage["incomplete"];

const CONTINUE_PROMPT =
  "Your last answer was cut off. Continue exactly where it stopped, without repeating anything or commenting on it.";

/** Room for the thinking and a long answer. Every offered Claude model accepts up to 128K. */
const ANTHROPIC_MAX_TOKENS = 64_000;

function textWithFiles(m: WebMessage): string {
  return (m.attachments ?? [])
    .filter((a) => a.kind === "text" && a.textContent)
    .reduce(
      (body, f) => `${body}\n\n--- File: ${f.name} ---\n\`\`\`\n${f.textContent}\n\`\`\``,
      m.content,
    );
}

function toSharedChatHistory(thread: WebThread): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of thread.messages) {
    if (m.isPreview) continue;
    const textBody = textWithFiles(m);
    const images: ImageAttachment[] = (m.role === "user" ? (m.attachments ?? []) : [])
      .filter((a): a is WebAttachment & { dataUrl: string } => a.kind === "image" && Boolean(a.dataUrl))
      .map((a) => {
        const mimeMatch = a.dataUrl.match(/^data:([^;]+);base64,/);
        return {
          id: a.id,
          name: a.name,
          mimeType: mimeMatch?.[1] ?? "image/png",
          dataUrl: a.dataUrl,
        };
      });
    if (m.role === "assistant" && !textBody.trim()) continue;
    if (m.role === "user" && !textBody.trim() && images.length === 0) continue;
    out.push({
      id: m.id,
      role: m.role,
      content: textBody,
      images: images.length > 0 ? images : undefined,
    });
  }
  if (out.at(-1)?.role === "assistant") {
    out.push({
      id: "continue",
      role: "user",
      content: CONTINUE_PROMPT,
    });
  }
  return out;
}

/**
 * Streams a browser-direct completion via the shared `@stoa/inference/client` engine,
 * inheriting automatic outbound secret masking, SSE idle watchdogs, transient retries,
 * and automatic `declinedParams` negotiation.
 */
export async function streamWebCompletion(
  thread: WebThread,
  settings: WebSettings,
  signal: AbortSignal,
  cb: StreamCallbacks,
): Promise<Incomplete> {
  const preset = getProviderPreset(settings.providerId);
  const apiKey = (settings.keys[settings.providerId] ?? "").trim();
  const baseUrl =
    settings.providerId === "custom"
      ? settings.customBaseUrl.trim().replace(/\/+$/, "")
      : preset.baseUrl;
  if (!isValidHttpUrl(baseUrl)) {
    throw new Error("Custom Base URL must be a valid http:// or https:// URL.");
  }
  const extraHeaders: Record<string, string> = {};
  if (preset.protocol === "anthropic") {
    extraHeaders["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (settings.providerId === "openrouter") {
    extraHeaders["HTTP-Referer"] =
      typeof window !== "undefined" ? window.location.origin : "https://stoa.chaxus.com";
    extraHeaders["X-Title"] = "Stoa Web";
  }

  const result = await streamChat({
    route: "cloud",
    baseUrl,
    apiKey,
    modelId: activeModel(settings),
    protocol: preset.protocol,
    extraHeaders,
    systemPrompt: settings.systemPrompt.trim(),
    history: toSharedChatHistory(thread),
    enableThinking: Boolean(settings.enableThinking),
    reasoningEffort:
      preset.protocol === "anthropic" ? (settings.enableThinking ? "medium" : "none") : undefined,
    cachePrompt: false,
    maxTokens: preset.protocol === "anthropic" ? ANTHROPIC_MAX_TOKENS : 0,
    temperature: preset.protocol === "anthropic" ? undefined : (settings.temperature ?? undefined),
    detectRepetitionLoop: false,
    signal,
    onDelta: (patch) => {
      if (patch.reasoning) cb.onReasoning?.(patch.reasoning);
      if (patch.content) cb.onDelta(patch.content);
    },
  });

  if (result.structuredFinishReason === "refusal") return "refused";
  if (
    result.structuredFinishReason === "length" ||
    result.structuredFinishReason === "incomplete"
  ) {
    return "cut-off";
  }
  return undefined;
}

export async function streamPreviewDemo(
  prompt: string,
  lang: "zh" | "en",
  signal: AbortSignal,
  cb: StreamCallbacks,
  modKey = "⌘",
): Promise<void> {
  const shortPrompt = prompt.trim().slice(0, 64);
  const reasoning =
    lang === "zh"
      ? "检测到当前为 Stoa Web 预览模式（尚未配置云端 API Key）。正在以流式预览方式展示对话体验与接入路径..."
      : "No Cloud API key is configured yet. Streaming an interactive Stoa Web preview...";

  const body =
    lang === "zh"
      ? `收到你的问题：「${shortPrompt}」

你正在使用 **Stoa Web 预览模式** —— 无需注册、完全纯浏览器运行。连接真实模型只需 10 秒，有两种方式：

1. **云端 API（推荐浏览器直连）**：点击左下角模型栏或按 \`${modKey},\` 打开设置，支持 **OpenRouter 一键登录**，或填入 **OpenAI / Anthropic / Gemini / DeepSeek** API Key（密钥仅保存在你当前的浏览器，直连模型厂商，绝不经过 Stoa 服务器）。
2. **桌面端应用（本地模型）**：想在本机运行 GGUF / Apple MLX 模型、离线语音或能操作文件的 Agent，点击右上角 **桌面端应用** 了解。`
      : `Got your prompt: "${shortPrompt}"

You are in **Stoa Web Preview Mode** — zero sign-up, running natively in your browser. Two ways to run a live model:

1. **Bring Your Own Cloud API (BYOK)**: Click the model pill below or press \`${modKey},\` to sign in with **OpenRouter OAuth** in one click, or paste an **OpenAI / Anthropic / Gemini / DeepSeek** API key (stored solely in your browser, sent directly to your provider).
2. **Desktop app (local models)**: For GGUF / Apple MLX models on your own computer, offline voice and tools that work on your files, see **Desktop app** in the top bar.`;

  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const id = setTimeout(resolve, ms);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(id);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });

  for (let i = 0; i < reasoning.length; i += 4) {
    if (signal.aborted) return;
    cb.onReasoning?.(reasoning.slice(i, i + 4));
    await sleep(14);
  }
  await sleep(80);
  for (let i = 0; i < body.length; i += 6) {
    if (signal.aborted) return;
    cb.onDelta(body.slice(i, i + 6));
    await sleep(12);
  }
}
