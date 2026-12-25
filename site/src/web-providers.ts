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
    defaultModel: "anthropic/claude-sonnet-4",
    models: [
      "anthropic/claude-sonnet-4",
      "openai/gpt-4o",
      "google/gemini-2.5-pro",
      "deepseek/deepseek-r1",
      "qwen/qwen3-235b-a22b",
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
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini", "o3-mini"],
    keyPlaceholder: "sk-proj-...",
    protocol: "openai",
    corsNoteZh: "浏览器直连 OpenAI 官方接口（密钥仅存本地 localStorage）",
    corsNoteEn: "Direct browser connection to OpenAI API (key stays in localStorage)",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
    models: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-latest", "claude-3-5-haiku-latest"],
    keyPlaceholder: "sk-ant-...",
    protocol: "anthropic",
    corsNoteZh: "启用 Anthropic 官方浏览器直连头，零中转直连 Claude",
    corsNoteEn: "Direct browser access to Claude via Anthropic CORS header",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro"],
    keyPlaceholder: "AIza...",
    protocol: "openai",
    corsNoteZh: "通过 Gemini OpenAI 兼容端点浏览器直连",
    corsNoteEn: "Direct browser connection via Gemini OpenAI-compatible endpoint",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    keyPlaceholder: "sk-...",
    protocol: "openai",
    corsNoteZh: "支持 DeepSeek V3 对话与 R1 深度推理思考过程",
    corsNoteEn: "Supports DeepSeek V3 chat and R1 reasoning stream",
  },
  {
    id: "custom",
    label: "Custom OpenAI API",
    baseUrl: "",
    defaultModel: "gpt-4o",
    models: [],
    keyPlaceholder: "sk-...",
    protocol: "openai",
    corsNoteZh: "任意支持 CORS 的 OpenAI 兼容端点（如自建网关 / SiliconFlow / Together）",
    corsNoteEn: "Any CORS-enabled OpenAI-compatible endpoint",
  },
];

export interface WebSettings {
  mode: "cloud" | "relay";
  providerId: WebProviderId;
  model: string;
  keys: Partial<Record<WebProviderId, string>>;
  customBaseUrl: string;
  customModel: string;
  relayUrl: string;
  relayToken: string;
  relayName: string;
  systemPrompt: string;
  temperature: number;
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
  createdAt: number;
}

export interface WebThread {
  id: string;
  title: string;
  messages: WebMessage[];
  createdAt: number;
  updatedAt: number;
}

export function getProviderPreset(id: WebProviderId): WebProviderPreset {
  return WEB_PROVIDERS.find((p) => p.id === id) ?? WEB_PROVIDERS[0];
}

export function defaultWebSettings(): WebSettings {
  return {
    mode: "cloud",
    providerId: "openrouter",
    model: "anthropic/claude-sonnet-4",
    keys: {},
    customBaseUrl: "",
    customModel: "",
    relayUrl: "",
    relayToken: "",
    relayName: "",
    systemPrompt: "",
    temperature: 0.7,
  };
}

export function isWebConfigured(settings: WebSettings): boolean {
  if (settings.mode === "relay") {
    return Boolean(settings.relayUrl.trim());
  }
  const key = (settings.keys[settings.providerId] ?? "").trim();
  if (settings.providerId === "custom") {
    return Boolean(settings.customBaseUrl.trim());
  }
  return Boolean(key);
}

export function getActiveEndpointLabel(settings: WebSettings, lang: "zh" | "en"): {
  label: string;
  tone: "live" | "ready" | "preview";
} {
  if (settings.mode === "relay" && settings.relayUrl.trim()) {
    const host = settings.relayName.trim() || "Desktop";
    return { label: `${host} · 5G Relay`, tone: "live" };
  }
  if (isWebConfigured(settings)) {
    const model =
      settings.providerId === "custom"
        ? settings.customModel.trim() || "Custom Model"
        : settings.model || getProviderPreset(settings.providerId).defaultModel;
    const shortModel = model.includes("/") ? model.split("/").pop() ?? model : model;
    return { label: shortModel, tone: "ready" };
  }
  return {
    label: lang === "zh" ? "预览模式 · 配置 API" : "Preview · Add API Key",
    tone: "preview",
  };
}

/**
 * Parse a `stoa://pair?url=...&token=...&name=...` deep link pasted from Desktop Stoa.
 */
export function parsePairingLink(raw: string): {
  url: string;
  token: string;
  name: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const normalized = trimmed.startsWith("stoa://")
      ? trimmed.replace(/^stoa:\/\//i, "https://stoa.local/")
      : trimmed;
    const u = new URL(normalized);
    const urlParam = u.searchParams.get("url")?.trim();
    const tokenParam = u.searchParams.get("token")?.trim() ?? "";
    const nameParam = u.searchParams.get("name")?.trim() ?? "";
    if (urlParam) {
      return { url: urlParam.replace(/\/+$/, ""), token: tokenParam, name: nameParam };
    }
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return { url: trimmed.replace(/\/+$/, ""), token: tokenParam, name: nameParam };
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Start OpenRouter OAuth PKCE right inside the browser.
 */
export async function startOpenRouterOAuth(): Promise<void> {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier = base64UrlEncode(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  sessionStorage.setItem("stoa.or.pkce", verifier);
  const callbackUrl = `${window.location.origin}/`;
  const authUrl = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(
    callbackUrl,
  )}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`;
  window.location.assign(authUrl);
}

export async function completeOpenRouterOAuthIfPresent(): Promise<string | null> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (!code) return null;
  const verifier = sessionStorage.getItem("stoa.or.pkce") ?? "";
  sessionStorage.removeItem("stoa.or.pkce");
  // Clean `?code=...` from URL bar without reload
  const cleanUrl = `${window.location.pathname}${window.location.hash}`;
  window.history.replaceState({}, "", cleanUrl);

  const res = await fetch("https://openrouter.ai/api/v1/auth/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      code_verifier: verifier || undefined,
      code_challenge_method: verifier ? "S256" : undefined,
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
  onDone: () => void;
}

interface ApiMsg {
  role: "system" | "user" | "assistant";
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
}

function buildOpenAiMessages(thread: WebThread, settings: WebSettings): ApiMsg[] {
  const out: ApiMsg[] = [];
  if (settings.systemPrompt.trim()) {
    out.push({ role: "system", content: settings.systemPrompt.trim() });
  }
  for (const m of thread.messages) {
    if (m.isPreview || m.error) continue;
    if (m.role === "assistant" && !m.content.trim()) continue;
    let textBody = m.content;
    const textFiles = (m.attachments ?? []).filter((a) => a.kind === "text" && a.textContent);
    if (textFiles.length > 0) {
      const appendix = textFiles
        .map((f) => `\n\n--- File: ${f.name} ---\n\`\`\`\n${f.textContent}\n\`\`\``)
        .join("");
      textBody += appendix;
    }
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
  return out;
}

export async function streamWebCompletion(
  thread: WebThread,
  settings: WebSettings,
  signal: AbortSignal,
  cb: StreamCallbacks,
): Promise<void> {
  if (settings.mode === "relay") {
    const base = settings.relayUrl.trim().replace(/\/+$/, "");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (settings.relayToken.trim()) {
      headers.Authorization = `Bearer ${settings.relayToken.trim()}`;
    }
    await streamOpenAiCompatible(
      `${base}/v1/chat/completions`,
      headers,
      settings.model || "default",
      buildOpenAiMessages(thread, settings),
      settings.temperature,
      signal,
      cb,
    );
    return;
  }

  const preset = getProviderPreset(settings.providerId);
  const apiKey = (settings.keys[settings.providerId] ?? "").trim();

  if (preset.protocol === "anthropic") {
    const messages = thread.messages
      .filter((m) => !m.isPreview && !m.error && (m.role === "user" || m.content.trim()))
      .map((m) => {
        let textBody = m.content;
        const textFiles = (m.attachments ?? []).filter((a) => a.kind === "text" && a.textContent);
        if (textFiles.length > 0) {
          textBody += textFiles
            .map((f) => `\n\n--- File: ${f.name} ---\n\`\`\`\n${f.textContent}\n\`\`\``)
            .join("");
        }
        return { role: m.role, content: textBody };
      });
    const res = await fetch(`${preset.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: settings.model || preset.defaultModel,
        max_tokens: 4096,
        temperature: settings.temperature,
        system: settings.systemPrompt.trim() || undefined,
        messages,
        stream: true,
      }),
      signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Anthropic API ${res.status}: ${errText.slice(0, 240)}`);
    }
    await readSseLines(res, (data) => {
      if (data === "[DONE]") return;
      const evt = JSON.parse(data) as {
        type?: string;
        delta?: { type?: string; text?: string; thinking?: string };
      };
      if (evt.type === "content_block_delta") {
        if (evt.delta?.type === "text_delta" && evt.delta.text) cb.onDelta(evt.delta.text);
        if (evt.delta?.type === "thinking_delta" && evt.delta.thinking) {
          cb.onReasoning?.(evt.delta.thinking);
        }
      }
    });
    cb.onDone();
    return;
  }

  const baseUrl =
    settings.providerId === "custom"
      ? settings.customBaseUrl.trim().replace(/\/+$/, "")
      : preset.baseUrl;
  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;
  const model =
    settings.providerId === "custom"
      ? settings.customModel.trim() || "gpt-4o"
      : settings.model || preset.defaultModel;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (settings.providerId === "openrouter") {
    headers["HTTP-Referer"] = window.location.origin;
    headers["X-Title"] = "Stoa Web";
  }

  await streamOpenAiCompatible(
    endpoint,
    headers,
    model,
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
  temperature: number,
  signal: AbortSignal,
  cb: StreamCallbacks,
): Promise<void> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages, temperature, stream: true }),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`API ${res.status}: ${errText.slice(0, 240)}`);
  }
  await readSseLines(res, (data) => {
    if (data === "[DONE]") return;
    const chunk = JSON.parse(data) as {
      choices?: Array<{
        delta?: { content?: string; reasoning_content?: string; reasoning?: string };
      }>;
    };
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    const reason = delta.reasoning_content ?? delta.reasoning;
    if (reason) cb.onReasoning?.(reason);
    if (delta.content) cb.onDelta(delta.content);
  });
  cb.onDone();
}

async function readSseLines(res: Response, onData: (payload: string) => void): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf("\n");
    while (idx !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith("data:")) {
        const payload = line.slice(5).trim();
        if (payload) {
          try {
            onData(payload);
          } catch {
            // ignore malformed chunk
          }
        }
      }
      idx = buf.indexOf("\n");
    }
  }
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
      ? "检测到当前为 Stoa Web 预览模式（尚未配置云端 API Key 或 5G 桌面中继）。正在以流式预览方式展示对话体验与接入路径..."
      : "No Cloud API key or 5G Desktop Relay is configured yet. Streaming an interactive Stoa Web preview...";

  const body =
    lang === "zh"
      ? `收到你的问题：「${shortPrompt}」

你正在使用 **Stoa Web 预览模式** —— 无需注册、完全纯浏览器运行。连接真实模型只需 10 秒，有三种方式：

1. **云端 API（推荐浏览器直连）**：点击左下角模型栏或按 \`⌘,\` 打开设置，支持 **OpenRouter 一键登录**，或填入 **OpenAI / Anthropic / Gemini / DeepSeek** API Key（密钥仅保存在你当前浏览器的 \`localStorage\`，直连模型厂商，绝不经过 Stoa 服务器）。
2. **5G 远程连接桌面端**：在电脑上的 Stoa 开启 Local AI Gateway，把 \`stoa://pair?...\` 配对链接粘贴进设置，即可在浏览器远程调用你家里 Mac 的本地 \`llama.cpp\` / MLX 模型。
3. **下载原生桌面端（本地离线模型）**：需要本地运行 Qwen / DeepSeek GGUF、Apple MLX、离线语音或 Seatbelt 沙箱 Agent 时，直接安装约 14 MB 的原生客户端：

\`\`\`bash
brew install --cask chaxus/stoa/stoa
\`\`\`

也可以直接点击右上角 **下载客户端** 前往五端下载页。`
      : `Got your prompt: "${shortPrompt}"

You are in **Stoa Web Preview Mode** — zero sign-up, running natively in your browser. Connect a live model in 10 seconds:

1. **Bring Your Own Cloud API (BYOK)**: Click the model pill below or press \`⌘,\` to sign in with **OpenRouter OAuth** in one click, or paste an **OpenAI / Anthropic / Gemini / DeepSeek** API key (stored solely in your browser's \`localStorage\`, sent directly to your provider).
2. **5G Desktop Relay**: Paste a \`stoa://pair?...\` link from Desktop Stoa inside Settings to drive your Mac's local \`llama.cpp\` / MLX models remotely from any browser.
3. **Native Desktop App (Local Models)**: Want offline GGUF / Apple MLX models, local voice dictation, and sandboxed workspace tools? Install the ~14 MB native client:

\`\`\`bash
brew install --cask chaxus/stoa/stoa
\`\`\`

Or click **Get App** in the top bar to visit the 5-platform download page.`;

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
  cb.onDone();
}
