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

export const WEB_PROVIDERS: readonly WebProviderPreset[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-5.6",
    models: [
      "anthropic/claude-sonnet-5.6",
      "openai/gpt-6.2-sol",
      "google/gemini-4-neon",
      "deepseek/deepseek-v4.1-flash",
      "qwen/qwen4-max",
    ],
    keyPlaceholder: "sk-or-v1-...",
    protocol: "openai",
    corsNoteZh: "推荐 · 原生支持浏览器 CORS 与官方 OAuth 一键登录，300+ 模型即开即用",
    corsNoteEn: "Recommended · Native browser CORS & 1-click OAuth PKCE with 300+ models",
    supportsOAuth: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6.2-sol",
    models: ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"],
    keyPlaceholder: "sk-proj-...",
    protocol: "openai",
    corsNoteZh: "浏览器直连 OpenAI 官方接口（密钥仅存本机浏览器）",
    corsNoteEn: "Direct browser connection to OpenAI API (key stays in your browser)",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-6",
    models: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"],
    keyPlaceholder: "sk-ant-...",
    protocol: "anthropic",
    corsNoteZh: "启用 Anthropic 官方浏览器直连头，零中转直连 Claude",
    corsNoteEn: "Direct browser access to Claude via Anthropic CORS header",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-helium",
    models: ["gemini-helium", "gemini-4-neon", "gemini-4-carbon"],
    keyPlaceholder: "AIza...",
    protocol: "openai",
    corsNoteZh: "通过 Gemini OpenAI 兼容端点浏览器直连",
    corsNoteEn: "Direct browser connection via Gemini OpenAI-compatible endpoint",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    keyPlaceholder: "sk-...",
    protocol: "openai",
    corsNoteZh: "浏览器直连 DeepSeek，并显示思考过程",
    corsNoteEn: "Direct browser connection to DeepSeek, with its reasoning shown",
  },
  {
    id: "custom",
    label: "Custom OpenAI API",
    baseUrl: "",
    defaultModel: "",
    models: [],
    keyPlaceholder: "sk-...",
    protocol: "openai",
    corsNoteZh: "任意支持 CORS 的 OpenAI 兼容端点（如自建网关 / SiliconFlow / Together）",
    corsNoteEn: "Any CORS-enabled OpenAI-compatible endpoint",
  },
];

export interface WebSettings {
  providerId: WebProviderId;
  model: string;
  keys: Partial<Record<WebProviderId, string>>;
  /** "session" keeps API keys in sessionStorage only. */
  keyStorage: "local" | "session";
  customBaseUrl: string;
  customModel: string;
  systemPrompt: string;
  /** null leaves it to the model. */
  temperature: number | null;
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

export function isWebConfigured(settings: WebSettings): boolean {
  const key = (settings.keys[settings.providerId] ?? "").trim();
  if (settings.providerId === "custom") {
    return Boolean(settings.customBaseUrl.trim() && settings.customModel.trim());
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
 * Start OpenRouter OAuth PKCE right inside the browser.
 */
export async function startOpenRouterOAuth(): Promise<void> {
  const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  sessionStorage.setItem(OAUTH_VERIFIER_KEY, verifier);
  sessionStorage.setItem(OAUTH_STATE_KEY, state);
  const callbackUrl = `${window.location.origin}/?state=${state}`;
  const authUrl = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(
    callbackUrl,
  )}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`;
  window.location.assign(authUrl);
}

export async function completeOpenRouterOAuthIfPresent(): Promise<string | null> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (!code) return null;
  const verifier = sessionStorage.getItem(OAUTH_VERIFIER_KEY);
  const state = sessionStorage.getItem(OAUTH_STATE_KEY);
  sessionStorage.removeItem(OAUTH_VERIFIER_KEY);
  sessionStorage.removeItem(OAUTH_STATE_KEY);
  // Clean `?code=...&state=...` from URL bar without reload
  const cleanUrl = `${window.location.pathname}${window.location.hash}`;
  window.history.replaceState({}, "", cleanUrl);
  if (!verifier || !state || params.get("state") !== state) {
    throw new Error("OpenRouter sign-in was not started in this tab. Please try again.");
  }

  const res = await fetch("https://openrouter.ai/api/v1/auth/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      code_verifier: verifier,
      code_challenge_method: "S256",
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenRouter OAuth exchange failed (${res.status})`);
  }
  const data = (await res.json()) as { key?: string };
  return data.key ?? null;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let str = "";
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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

interface ApiMsg {
  role: "system" | "user" | "assistant";
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
}

function textWithFiles(m: WebMessage): string {
  return (m.attachments ?? [])
    .filter((a) => a.kind === "text" && a.textContent)
    .reduce((body, f) => `${body}\n\n--- File: ${f.name} ---\n\`\`\`\n${f.textContent}\n\`\`\``, m.content);
}

/** Whether the request would end with an unfinished answer, which the model is then asked to continue. */
function endsWithAnswer(messages: ReadonlyArray<{ role: string }>): boolean {
  return messages.at(-1)?.role === "assistant";
}

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

function buildAnthropicMessages(
  thread: WebThread,
): Array<{ role: WebMessage["role"]; content: AnthropicBlock[] }> {
  const out = thread.messages
    .filter((m) => !m.isPreview)
    .map((m) => {
      const content: AnthropicBlock[] = [];
      for (const a of m.role === "user" ? (m.attachments ?? []) : []) {
        const parsed = a.kind === "image" ? a.dataUrl?.match(/^data:([^;]+);base64,(.+)$/) : null;
        if (parsed) {
          content.push({
            type: "image",
            source: { type: "base64", media_type: parsed[1], data: parsed[2] },
          });
        }
      }
      const text = textWithFiles(m);
      if (text.trim()) content.push({ type: "text", text });
      return { role: m.role, content };
    })
    .filter((m) => m.content.length > 0);
  return endsWithAnswer(out)
    ? [...out, { role: "user", content: [{ type: "text", text: CONTINUE_PROMPT }] }]
    : out;
}

function buildOpenAiMessages(thread: WebThread, settings: WebSettings): ApiMsg[] {
  const out: ApiMsg[] = [];
  if (settings.systemPrompt.trim()) {
    out.push({ role: "system", content: settings.systemPrompt.trim() });
  }
  for (const m of thread.messages) {
    if (m.isPreview) continue;
    if (m.role === "assistant" && !m.content.trim()) continue;
    const textBody = textWithFiles(m);
    const images = (m.attachments ?? []).filter((a) => a.kind === "image" && a.dataUrl);
    if (m.role === "user" && images.length > 0) {
      out.push({
        role: "user",
        content: [
          { type: "text", text: textBody || "Describe the attached image(s)." },
          ...images.map((img) => ({
            type: "image_url",
            image_url: { url: img.dataUrl ?? "" },
          })),
        ],
      });
    } else {
      out.push({ role: m.role, content: textBody });
    }
  }
  if (endsWithAnswer(out)) out.push({ role: "user", content: CONTINUE_PROMPT });
  return out;
}

export async function streamWebCompletion(
  thread: WebThread,
  settings: WebSettings,
  signal: AbortSignal,
  cb: StreamCallbacks,
): Promise<Incomplete> {
  const preset = getProviderPreset(settings.providerId);
  const apiKey = (settings.keys[settings.providerId] ?? "").trim();

  if (preset.protocol === "anthropic") {
    const res = await fetch(`${preset.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: activeModel(settings),
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: settings.systemPrompt.trim() || undefined,
        messages: buildAnthropicMessages(thread),
        stream: true,
      }),
      signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Anthropic API ${res.status}: ${errText.slice(0, 240)}`);
    }
    let stopReason = "";
    await readSseLines(res, (data) => {
      const evt = data as {
        type?: string;
        error?: { type?: string; message?: string };
        delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string | null };
      };
      if (evt.type === "error") {
        throw new Error(evt.error?.message || evt.error?.type || "Anthropic stream error");
      }
      if (evt.type === "content_block_delta") {
        if (evt.delta?.type === "text_delta" && evt.delta.text) cb.onDelta(evt.delta.text);
        if (evt.delta?.type === "thinking_delta" && evt.delta.thinking) {
          cb.onReasoning?.(evt.delta.thinking);
        }
      }
      if (evt.type === "message_delta" && evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
    });
    if (stopReason === "refusal") return "refused";
    // No reason at all means that the connection ended before the answer did.
    return ["", "max_tokens", "model_context_window_exceeded"].includes(stopReason) ? "cut-off" : undefined;
  }

  const baseUrl =
    settings.providerId === "custom"
      ? settings.customBaseUrl.trim().replace(/\/+$/, "")
      : preset.baseUrl;
  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (settings.providerId === "openrouter") {
    headers["HTTP-Referer"] = window.location.origin;
    headers["X-Title"] = "Stoa Web";
  }

  return streamOpenAiCompatible(
    endpoint,
    headers,
    activeModel(settings),
    buildOpenAiMessages(thread, settings),
    settings.temperature,
    signal,
    cb,
  );
}

async function streamOpenAiCompatible(
  endpoint: string,
  headers: Record<string, string>,
  model: string,
  messages: ApiMsg[],
  temperature: number | null,
  signal: AbortSignal,
  cb: StreamCallbacks,
): Promise<Incomplete> {
  const send = (withTemperature: boolean) =>
    fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, messages, stream: true, ...(withTemperature ? { temperature } : {}) }),
      signal,
    });
  let res = await send(temperature !== null);
  let errText = res.ok ? "" : await res.text().catch(() => "");
  // Reasoning models refuse a temperature.
  if (res.status === 400 && temperature !== null && /temperature/i.test(errText)) {
    res = await send(false);
    errText = res.ok ? "" : await res.text().catch(() => "");
  }
  if (!res.ok) throw new Error(`API ${res.status}: ${errText.slice(0, 240)}`);
  let finishReason = "";
  const sawDone = await readSseLines(res, (data) => {
    const chunk = data as {
      error?: { message?: string } | string;
      choices?: Array<{
        delta?: { content?: string; reasoning_content?: string; reasoning?: string };
        finish_reason?: string | null;
      }>;
    };
    if (chunk.error) {
      throw new Error(
        typeof chunk.error === "string" ? chunk.error : chunk.error.message || "Upstream stream error",
      );
    }
    finishReason = chunk.choices?.[0]?.finish_reason || finishReason;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    const reason = delta.reasoning_content ?? delta.reasoning;
    if (reason) cb.onReasoning?.(reason);
    if (delta.content) cb.onDelta(delta.content);
  });
  if (finishReason === "content_filter") return "refused";
  // Some servers send no reason, only the end mark. Neither means that the connection ended early.
  if (!finishReason) return sawDone ? undefined : "cut-off";
  // The last two are DeepSeek's.
  return ["length", "insufficient_system_resource", "aborted"].includes(finishReason) ? "cut-off" : undefined;
}

/**
 * Skips malformed chunks, but lets errors thrown by `onData` fail the request.
 * Resolves to whether the `[DONE]` mark came.
 */
async function readSseLines(res: Response, onData: (event: object) => void): Promise<boolean> {
  const reader = res.body?.getReader();
  if (!reader) return false;
  let sawDone = false;
  const decoder = new TextDecoder();
  const handleLine = (raw: string) => {
    const line = raw.trim();
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") {
      sawDone = true;
      return;
    }
    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      return;
    }
    if (typeof event === "object" && event !== null) onData(event);
  };
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (buf + decoder.decode(value, { stream: true })).split("\n");
      buf = lines.pop() ?? "";
      lines.forEach(handleLine);
    }
    handleLine(buf + decoder.decode());
  } catch (err) {
    void reader.cancel().catch(() => undefined);
    throw err;
  }
  return sawDone;
}

export async function streamPreviewDemo(
  prompt: string,
  lang: "zh" | "en",
  signal: AbortSignal,
  cb: StreamCallbacks,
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

1. **云端 API（推荐浏览器直连）**：点击左下角模型栏或按 \`⌘,\` 打开设置，支持 **OpenRouter 一键登录**，或填入 **OpenAI / Anthropic / Gemini / DeepSeek** API Key（密钥仅保存在你当前的浏览器，直连模型厂商，绝不经过 Stoa 服务器）。
2. **桌面端应用（本地模型）**：想在本机运行 GGUF / Apple MLX 模型、离线语音或能操作文件的 Agent，点击右上角 **桌面端应用** 了解。`
      : `Got your prompt: "${shortPrompt}"

You are in **Stoa Web Preview Mode** — zero sign-up, running natively in your browser. Two ways to run a live model:

1. **Bring Your Own Cloud API (BYOK)**: Click the model pill below or press \`⌘,\` to sign in with **OpenRouter OAuth** in one click, or paste an **OpenAI / Anthropic / Gemini / DeepSeek** API key (stored solely in your browser, sent directly to your provider).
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
