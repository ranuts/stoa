import { isContextOverflowError, maskSecretsForCloud, OUT_OF_CREDIT } from "@stoa/core/secret-mask";
import type {
  ChatMessage,
  OpenAIToolDef,
  ProviderCapabilities,
  ProviderProtocol,
  ReasoningEffort,
  RouteTarget,
  ServerStatus,
  StructuredFinishReason,
  ToolCallRecord,
  TurnMetrics,
} from "@stoa/core/types";
import { resolveProviderCapabilities } from "./cloud-presets";
import { createRepetitionGuard } from "./stream-guard";
import { isValidToolImageDataUrl } from "./tool-media";

function normalizeBaseUrl(raw: string, fallback = "http://127.0.0.1:8080"): string {
  const trimmed = raw.trim() || fallback;
  try {
    const u = new URL(trimmed);
    const cleanPath = u.pathname.replace(/\/+$/, "");
    return `${u.origin}${cleanPath}${u.search}`;
  } catch {
    return trimmed.replace(/\/+$/, "") || fallback;
  }
}

function rewriteEndpointPath(
  baseUrl: string,
  transform: (cleanPath: string) => string,
  fallback = "http://127.0.0.1:8080",
): string {
  const normalized = normalizeBaseUrl(baseUrl, fallback);
  try {
    const u = new URL(normalized);
    const cleanPath = u.pathname.replace(/\/+$/, "");
    u.pathname = transform(cleanPath);
    return u.toString();
  } catch {
    return transform(normalized);
  }
}

/**
 * Appends `/v1` unless the base URL already includes a version segment
 * (`/v1`, GLM's `/v4`, Gemini's `/v1beta/openai`), preserving query strings (e.g. Azure `?api-version=...`).
 */
const API_VERSION_SEGMENT_RE = /\/v\d+(?:(?:alpha|beta|preview)\d*)?(?:\/|$)/i;

export function versionedApiBase(baseUrl: string): string {
  return rewriteEndpointPath(baseUrl, (cleanPath) =>
    API_VERSION_SEGMENT_RE.test(cleanPath) ? cleanPath : `${cleanPath}/v1`,
  );
}

export function buildChatUrl(baseUrl: string): string {
  return rewriteEndpointPath(baseUrl, (cleanPath) => {
    if (cleanPath.endsWith("/chat/completions")) return cleanPath;
    const versioned = API_VERSION_SEGMENT_RE.test(cleanPath)
      ? cleanPath
      : `${cleanPath}/v1`;
    return `${versioned}/chat/completions`;
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function saveKvSlot(baseUrl: string, filename: string): Promise<boolean> {
  const url = normalizeBaseUrl(baseUrl);
  try {
    const res = await fetchWithTimeout(
      `${url}/slots/0?action=save`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename }),
      },
      10_000,
    );
    return res.ok;
  } catch {
    return false;
  }
}

const inFlightKvRestores = new Map<string, Promise<boolean>>();

export function restoreKvSlot(baseUrl: string, filename: string): Promise<boolean> {
  const url = normalizeBaseUrl(baseUrl);
  const key = `${url}\0${filename}`;
  const existing = inFlightKvRestores.get(key);
  if (existing) return existing;
  const req = fetchWithTimeout(
    `${url}/slots/0?action=restore`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename }),
    },
    10_000,
  ).then(
    (res) => res.ok,
    () => false,
  );
  inFlightKvRestores.set(key, req);
  void req.finally(() => {
    if (inFlightKvRestores.get(key) === req) inFlightKvRestores.delete(key);
  });
  return req;
}

export async function checkServerHealth(baseUrl: string): Promise<ServerStatus> {
  const url = normalizeBaseUrl(baseUrl);
  try {
    const healthRes = await fetchWithTimeout(`${url}/health`, undefined, 3000);
    if (!healthRes.ok) {
      return {
        state: "offline",
        modelName: "Unavailable",
        detail: `HTTP ${healthRes.status}`,
      };
    }

    let modelName = "llama-server";
    try {
      const modelsRes = await fetchWithTimeout(`${url}/v1/models`, undefined, 2500);
      if (modelsRes.ok) {
        const payload = (await modelsRes.json()) as {
          data?: Array<{ id?: string }>;
        };
        const first = payload.data?.[0]?.id;
        if (first) {
          modelName = first.split("/").pop() ?? first;
        }
      }
    } catch {
      // /v1/models is optional if /health succeeded
    }

    return {
      state: "online",
      modelName,
      detail: "Ready",
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      state: "offline",
      modelName: "Offline",
      detail: msg.slice(0, 64),
    };
  }
}

export interface StreamChatParams {
  route: RouteTarget;
  baseUrl: string;
  apiKey?: string;
  modelId?: string;
  /** Optional explicit wire protocol override (enables custom Anthropic-compatible proxies). */
  protocol?: ProviderProtocol;
  /** Optional declarative provider capability overrides. */
  capabilities?: Partial<ProviderCapabilities>;
  /** Optional extra HTTP headers merged into outbound requests (e.g. CORS / referer headers). */
  extraHeaders?: Record<string, string>;
  systemPrompt: string;
  history: ChatMessage[];
  extraMessages?: Array<Record<string, unknown>>;
  enableThinking: boolean;
  /** Optional graded reasoning budget (`none` | `low` | `medium` | `high` | `xhigh`) for engines that support it. */
  reasoningEffort?: ReasoningEffort;
  cachePrompt: boolean;
  strictJson?: boolean;
  tools?: OpenAIToolDef[];
  /** The model may not call the tools it is shown. They stay in the request because removing them empties the cache. */
  noToolCalls?: boolean;
  maxTokens: number;
  /** Optional sampling temperature; omitted from payload when undefined. */
  temperature?: number;
  /** Optional anti-repetition sampling parameters for local/low-bit models (auto-dropped if a server declines them). */
  minP?: number;
  repeatPenalty?: number;
  presencePenalty?: number;
  /** Enables streaming n-gram repetition-loop circuit breaking (defaults to true for local routes). */
  detectRepetitionLoop?: boolean;
  signal: AbortSignal;
  /** Optional per-chunk idle timeout in ms (defaults to 90_000) to abort stalled SSE streams. */
  streamIdleTimeoutMs?: number;
  /** How long a cloud service may take until it begins to answer (defaults to 240_000). Models on this computer or network have no limit. */
  responseTimeoutMs?: number;
  onDelta: (patch: { content?: string; reasoning?: string }) => void;
}

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;
const DEFAULT_RESPONSE_TIMEOUT_MS = 240_000;

/**
 * Consumes an SSE stream with a single reusable abort listener + idle watchdog
 * instead of allocating a new Promise, timer, and listener per chunk.
 */
async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  idleTimeoutMs: number,
  signal: AbortSignal,
  onLine: (line: string) => boolean | void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let cancelled = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stallReject: ((err: Error) => void) | null = null;

  const cancelReader = () => {
    if (cancelled) return;
    cancelled = true;
    void reader.cancel().catch(() => {});
  };

  const clearWatchdog = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  let exitError: Error | null = null;
  const stallPromise = new Promise<never>((_, reject) => {
    stallReject = reject;
  });
  // Prevent unhandled rejection if stall/abort fires while not inside Promise.race
  stallPromise.catch(() => {});

  const triggerExitError = (err: Error) => {
    if (!exitError) exitError = err;
    stallReject?.(exitError);
    cancelReader();
  };

  const armWatchdog = () => {
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return;
    clearWatchdog();
    idleTimer = setTimeout(() => {
      triggerExitError(
        new Error(`Stream stalled: no data received for ${Math.round(idleTimeoutMs / 1000)}s`),
      );
    }, idleTimeoutMs);
  };

  const onAbort = () => {
    clearWatchdog();
    triggerExitError(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
  };

  if (signal.aborted) {
    cancelReader();
    reader.releaseLock();
    throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
  }
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      if (exitError) throw exitError;
      armWatchdog();
      const readRes = await Promise.race([reader.read(), stallPromise]);
      clearWatchdog();
      if (exitError) throw exitError;
      if (readRes.done) break;
      buffer += decoder.decode(readRes.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        if (onLine(rawLine) === false) {
          cancelReader();
          return;
        }
      }
    }
    if (exitError) throw exitError;
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const rawLine of buffer.split("\n")) {
        if (onLine(rawLine) === false) break;
      }
    }
  } catch (err) {
    cancelReader();
    throw err;
  } finally {
    clearWatchdog();
    signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

export interface StreamChatResult {
  metrics: TurnMetrics;
  toolCalls: ToolCallRecord[];
  finishReason?: string;
  /** Normalized finish classification across OpenAI, Anthropic, DeepSeek, and local engines. */
  structuredFinishReason?: StructuredFinishReason;
  /** The answer broke off: nothing said it was finished. Its tool calls may be cut, so none are passed on. */
  incomplete?: boolean;
  /** With tool calls: this round as a message for `extraMessages`, before the results of its tools. */
  assistantTurn?: Record<string, unknown>;
}

/** The reply reached the most text it may have (includes DeepSeek resource/abort cutoffs). */
export const isCutOff = (finishReason?: string): boolean =>
  [
    "length",
    "max_tokens",
    "model_context_window_exceeded",
    "insufficient_system_resource",
    "aborted",
  ].includes(finishReason ?? "");

/** The provider or the model declined to answer. */
export const isRefusal = (finishReason?: string): boolean =>
  ["refusal", "content_filter"].includes(finishReason ?? "");

/** Normalizes vendor-specific stop reasons into a single structured classification. */
export function classifyFinishReason(
  finishReason?: string,
  incomplete?: boolean,
  hasToolCalls = false,
): StructuredFinishReason {
  if (finishReason === "repetition_loop") return "repetition_loop";
  if (isRefusal(finishReason)) return "refusal";
  if (isCutOff(finishReason)) return "length";
  if (incomplete) return "incomplete";
  if (hasToolCalls || finishReason === "tool_calls" || finishReason === "tool_use") return "tool_calls";
  return "stop";
}

/**
 * A round exactly as its provider sent it. Thinking and signatures must go back unchanged for the
 * tools to go on, and only to the model that wrote them.
 */
interface ProviderReplay {
  source: string;
  message: Record<string, unknown>;
}

const sourceOf = (params: StreamChatParams): string =>
  `${normalizeBaseUrl(params.baseUrl)}|${params.modelId?.trim() ?? ""}`;

function assistantTurnOf(
  text: string,
  toolCalls: ToolCallRecord[],
  replay?: ProviderReplay,
): Record<string, unknown> | undefined {
  if (toolCalls.length === 0) return undefined;
  return {
    role: "assistant",
    content: text || null,
    tool_calls: toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.args },
    })),
    ...(replay ? { replay } : {}),
  };
}

const MAX_RETAINED_TOOL_IMAGES = 2;

/**
 * Selects only the newest `MAX_RETAINED_TOOL_IMAGES` tool screenshots across `extraMessages`
 * so multi-step UI verification loops never blow up vision token budgets.
 */
function recentToolImageIndices(extraMessages: readonly Record<string, unknown>[]): Set<number> {
  const keep = new Set<number>();
  let remaining = MAX_RETAINED_TOOL_IMAGES;
  for (let i = extraMessages.length - 1; i >= 0 && remaining > 0; i--) {
    const imgs = extraMessages[i]?._toolImages;
    if (Array.isArray(imgs) && imgs.some(isValidToolImageDataUrl)) {
      keep.add(i);
      remaining -= Math.min(remaining, imgs.filter(isValidToolImageDataUrl).length);
    }
  }
  return keep;
}

/** The rounds so far: as the provider sent them if it is still the same model, plain for any other. */
function roundsFor(
  params: StreamChatParams,
  opts?: { emitUserImageMessages?: boolean },
): Array<Record<string, unknown>> {
  const emitUserImages = opts?.emitUserImageMessages !== false;
  const extra = params.extraMessages ?? [];
  const keepImagesAt = recentToolImageIndices(extra);
  const out: Array<Record<string, unknown>> = [];
  let pendingImages: string[] = [];

  const flushPendingImages = (mergeIntoUser?: Record<string, unknown>): Record<string, unknown> | null => {
    if (pendingImages.length === 0) return mergeIntoUser ?? null;
    const imgs = pendingImages.splice(0, pendingImages.length);
    const parts: OpenAIContentPart[] = [
      {
        type: "text",
        text:
          typeof mergeIntoUser?.content === "string" && mergeIntoUser.content
            ? `${mergeIntoUser.content}\n\n[Screenshot(s) captured by the tool above]`
            : "[Screenshot(s) captured by the tool above]",
      },
      ...imgs.map((url): OpenAIContentPart => ({ type: "image_url", image_url: { url } })),
    ];
    return { role: "user", content: parts };
  };

  for (let i = 0; i < extra.length; i++) {
    const { replay, _toolImages, ...plain } = extra[i];
    const own = replay as ProviderReplay | undefined;
    const msg = params.route === "cloud" && own?.source === sourceOf(params) ? own.message : plain;
    if (msg.role === "tool") {
      const validImgs =
        keepImagesAt.has(i) && Array.isArray(_toolImages)
          ? _toolImages.filter((url): url is string => isValidToolImageDataUrl(url))
          : [];
      if (!emitUserImages) {
        // Native Anthropic path: keep `_toolImages` attached so `buildAnthropicMessagesPayload`
        // emits native `tool_result` image blocks without breaking trailing user messages.
        out.push(validImgs.length > 0 ? { ...msg, _toolImages: validImgs } : msg);
      } else {
        out.push(msg);
        for (const url of validImgs) pendingImages.push(url);
      }
      continue;
    }
    if (emitUserImages && pendingImages.length > 0) {
      if (msg.role === "user" && typeof msg.content === "string") {
        const merged = flushPendingImages(msg);
        if (merged) out.push(merged);
        continue;
      }
      const imgMsg = flushPendingImages();
      if (imgMsg) out.push(imgMsg);
    }
    out.push(msg);
  }

  if (emitUserImages && pendingImages.length > 0) {
    const imgMsg = flushPendingImages();
    if (imgMsg) out.push(imgMsg);
  }
  return out;
}

const isThinkingBlock = (block: unknown): boolean =>
  /thinking$/.test(String((block as { type?: unknown } | null)?.type));

/** Signed thinking is only valid after the exact text it followed, so it goes when that text is shortened. */
export function dropSignedThinking(
  extraMessages: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return extraMessages.map((m) => {
    const replay = m.replay as ProviderReplay | undefined;
    if (!replay) return m;
    const { reasoning_details: _signed, ...message } = replay.message;
    const content = Array.isArray(message.content)
      ? message.content.filter((block) => !isThinkingBlock(block))
      : message.content;
    return { ...m, replay: { ...replay, message: { ...message, content } } };
  });
}

interface LlamaTimings {
  prompt_ms?: number;
  prompt_n?: number;
  cache_n?: number;
  predicted_n?: number;
  predicted_per_second?: number;
  draft_n?: number;
  draft_n_accepted?: number;
}

type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

function toOpenAIMessage(m: ChatMessage): Record<string, unknown> {
  if (m.role === "user" && m.images && m.images.length > 0) {
    const parts: OpenAIContentPart[] = [];
    if (m.content) {
      parts.push({ type: "text", text: m.content });
    }
    for (const img of m.images) {
      parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
    }
    return { role: m.role, content: parts };
  }
  return { role: m.role, content: m.content };
}

/** Some chat templates reject two user turns in a row. */
function joinUserTurns(history: ChatMessage[]): ChatMessage[] {
  return history.reduce<ChatMessage[]>((out, m) => {
    const last = out.at(-1);
    if (m.role !== "user" || last?.role !== "user") return [...out, m];
    const images = [...(last.images ?? []), ...(m.images ?? [])];
    return [
      ...out.slice(0, -1),
      {
        ...m,
        content: [last.content, m.content].filter(Boolean).join("\n\n"),
        images: images.length > 0 ? images : undefined,
      },
    ];
  }, []);
}

const CACHED = { cache_control: { type: "ephemeral" } } as const;

function withCacheMark(message: Record<string, unknown>): Record<string, unknown> {
  if (typeof message.content === "string" && message.content) {
    return { ...message, content: [{ type: "text", text: message.content, ...CACHED }] };
  }
  if (Array.isArray(message.content) && message.content.length > 0) {
    const blocks = message.content.slice();
    const last = blocks[blocks.length - 1];
    if (last && typeof last === "object") {
      blocks[blocks.length - 1] = { ...(last as Record<string, unknown>), ...CACHED };
      return { ...message, content: blocks };
    }
  }
  return message;
}

export function isAnthropicEndpoint(baseUrl: string, protocol?: ProviderProtocol): boolean {
  return resolveProviderCapabilities(baseUrl, { protocol }).protocol === "anthropic";
}

function buildAnthropicMessagesUrl(baseUrl: string): string {
  return rewriteEndpointPath(
    baseUrl,
    (cleanPath) => {
      if (cleanPath.endsWith("/messages")) return cleanPath;
      if (cleanPath.endsWith("/v1")) return `${cleanPath}/messages`;
      return `${cleanPath}/v1/messages`;
    },
    "https://api.anthropic.com/v1",
  );
}

function parseDataUrlBase64(dataUrl: string): { mediaType: string; data: string } | null {
  const m = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (!m) return null;
  let mediaType = m[1].trim().toLowerCase();
  if (mediaType === "image/jpg") mediaType = "image/jpeg";
  const data = m[2].replace(/\s+/g, "");
  if (!data) return null;
  return { mediaType, data };
}

function sanitizeJsonValue(val: unknown): unknown {
  if (typeof val === "string") return maskSecretsForCloud(val).text;
  if (Array.isArray(val)) return val.map(sanitizeJsonValue);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = sanitizeJsonValue(v);
    }
    return out;
  }
  return val;
}

function sanitizeCloudMessage(msg: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...msg };
  if (typeof out.content === "string") {
    out.content = maskSecretsForCloud(out.content).text;
  }
  if (typeof out.reasoning_content === "string") {
    out.reasoning_content = maskSecretsForCloud(out.reasoning_content).text;
  }
  if (Array.isArray(out.reasoning_details)) {
    out.reasoning_details = out.reasoning_details.map((block) => {
      if (!block || typeof block !== "object") return block;
      const b = { ...(block as Record<string, unknown>) };
      // Preserve opaque encrypted reasoning tokens intact, but redact cleartext reasoning fields.
      if (b.type === "reasoning.encrypted") return b;
      if (typeof b.text === "string") b.text = maskSecretsForCloud(b.text).text;
      if (typeof b.summary === "string") b.summary = maskSecretsForCloud(b.summary).text;
      if (typeof b.content === "string") b.content = maskSecretsForCloud(b.content).text;
      return b;
    });
  }
  if (Array.isArray(out.content)) {
    out.content = out.content.map((block) => {
      if (!block || typeof block !== "object") return block;
      const b = { ...(block as Record<string, unknown>) };
      if (typeof b.text === "string") b.text = maskSecretsForCloud(b.text).text;
      if (typeof b.content === "string") b.content = maskSecretsForCloud(b.content).text;
      return b;
    });
  }
  if (Array.isArray(out.tool_calls)) {
    out.tool_calls = out.tool_calls.map((tc) => {
      if (!tc || typeof tc !== "object") return tc;
      const item = { ...(tc as Record<string, unknown>) };
      if (item.function && typeof item.function === "object") {
        const fn = { ...(item.function as Record<string, unknown>) };
        if (typeof fn.arguments === "string") {
          fn.arguments = maskSecretsForCloud(fn.arguments).text;
        }
        item.function = fn;
      }
      return item;
    });
  }
  return out;
}

const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504]);

/** Whether the address is on this computer or in the home network, where a model may load for long before it answers. */
function isNearby(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return (
    !host.includes(".") ||
    /\.(?:local|localhost|lan|internal|home\.arpa)$/.test(host) ||
    /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$/.test(host)
  );
}

/** Limits only the wait for the headers; the body goes on for as long as the caller's signal allows. */
async function fetchWithin(url: string, init: RequestInit, limitMs: number): Promise<Response> {
  const ending = new AbortController();
  const forwardAbort = () => ending.abort();
  // Stays after the headers, so that the caller can also end the body
  init.signal?.addEventListener("abort", forwardAbort, { once: true });
  if (init.signal?.aborted) ending.abort();
  const timer = setTimeout(() => ending.abort(), limitMs);
  try {
    return await fetch(url, { ...init, signal: ending.signal });
  } catch (err) {
    init.signal?.removeEventListener("abort", forwardAbort);
    if (!ending.signal.aborted || init.signal?.aborted) throw err;
    throw new Error(`Cloud API timed out: no answer for ${Math.round(limitMs / 1000)}s`);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit,
  { route, responseTimeoutMs = DEFAULT_RESPONSE_TIMEOUT_MS }: Pick<StreamChatParams, "route" | "responseTimeoutMs">,
): Promise<Response> {
  const maxRetries = route === "cloud" ? 2 : 0;
  const isUnlimited = route !== "cloud" || isNearby(url);
  let attempt = 0;
  while (true) {
    const res = await (isUnlimited ? fetch(url, init) : fetchWithin(url, init, responseTimeoutMs));
    if (!TRANSIENT_HTTP_STATUSES.has(res.status) || attempt >= maxRetries || init.signal?.aborted) {
      return res;
    }
    await res.body?.cancel().catch(() => undefined);
    attempt++;
    const retryAfter = Number(res.headers.get("retry-after") ?? "");
    const delayMs =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(8_000, retryAfter * 1000)
        : Math.min(4_000, 600 * 2 ** (attempt - 1));
    await new Promise<void>((resolve, reject) => {
      if (init.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const onAbort = () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      };
      const t = setTimeout(() => {
        init.signal?.removeEventListener("abort", onAbort);
        resolve();
      }, delayMs);
      init.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

function appendAnthropicMessage(
  messages: Array<Record<string, unknown>>,
  role: "user" | "assistant",
  blocks: Array<Record<string, unknown>>,
): void {
  if (blocks.length === 0) return;
  const last = messages[messages.length - 1];
  if (last && last.role === role) {
    const prevBlocks = Array.isArray(last.content)
      ? (last.content as Array<Record<string, unknown>>)
      : typeof last.content === "string" && last.content
        ? [{ type: "text", text: last.content }]
        : [];
    last.content = [...prevBlocks, ...blocks];
  } else {
    messages.push({ role, content: blocks });
  }
}

function markLastBlockCached(messages: Array<Record<string, unknown>>): void {
  const last = messages.at(-1);
  if (!last || !Array.isArray(last.content)) return;
  last.content = last.content.map((block: Record<string, unknown>, i: number, all: unknown[]) =>
    i === all.length - 1 ? { ...block, ...CACHED } : block,
  );
}

/** Thinking is signed, so it is the one thing that goes back as it came. */
function maskAnthropicBlock(block: Record<string, unknown>): Record<string, unknown> {
  if (typeof block.text === "string") return { ...block, text: maskSecretsForCloud(block.text).text };
  if (block.type === "tool_use") return { ...block, input: sanitizeJsonValue(block.input) };
  return block;
}

function parseToolInput(args: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(args || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    // The tool itself reports arguments it cannot read
    return {};
  }
}

export function buildAnthropicMessagesPayload(
  history: ChatMessage[],
  extraMessages: Array<Record<string, unknown>> = [],
  cachePrompt = true,
): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [];
  const sent = history.filter((msg) => !msg.error);
  for (const m of sent) {
    // Everything before the newest question is the same next time; the question itself is not
    if (cachePrompt && m === sent.at(-1)) markLastBlockCached(messages);
    if (m.role === "user" && m.images && m.images.length > 0) {
      const blocks: Array<Record<string, unknown>> = [];
      for (const img of m.images) {
        const parsed = parseDataUrlBase64(img.dataUrl);
        if (parsed) {
          blocks.push({
            type: "image",
            source: { type: "base64", media_type: parsed.mediaType, data: parsed.data },
          });
        }
      }
      if (m.content.trim()) blocks.push({ type: "text", text: maskSecretsForCloud(m.content).text });
      appendAnthropicMessage(messages, "user", blocks);
    } else if (m.role === "user" || m.role === "assistant") {
      if (m.content.trim()) {
        appendAnthropicMessage(messages, m.role, [
          { type: "text", text: maskSecretsForCloud(m.content).text },
        ]);
      }
    }
  }

  const keepToolImagesAt = recentToolImageIndices(extraMessages);
  for (let idx = 0; idx < extraMessages.length; idx++) {
    const extra = extraMessages[idx];
    if (extra.role === "assistant" && Array.isArray(extra.content)) {
      appendAnthropicMessage(messages, "assistant", extra.content.map(maskAnthropicBlock));
    } else if (extra.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (typeof extra.content === "string" && extra.content) {
        blocks.push({ type: "text", text: maskSecretsForCloud(extra.content).text });
      }
      if (Array.isArray(extra.tool_calls)) {
        for (const tc of extra.tool_calls as Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>) {
          const name = tc.function?.name;
          if (!name) continue;
          blocks.push({
            type: "tool_use",
            id: tc.id || `call_${blocks.length}`,
            name,
            input: sanitizeJsonValue(parseToolInput(tc.function?.arguments ?? "")),
          });
        }
      }
      appendAnthropicMessage(messages, "assistant", blocks);
    } else if (extra.role === "tool" && typeof extra.content === "string") {
      const maskedText = maskSecretsForCloud(extra.content).text;
      const rawImgs = keepToolImagesAt.has(idx) && Array.isArray(extra._toolImages) ? extra._toolImages : [];
      const imgBlocks: Array<Record<string, unknown>> = [];
      for (const url of rawImgs) {
        if (!isValidToolImageDataUrl(url)) continue;
        const parsed = parseDataUrlBase64(url);
        if (parsed) {
          imgBlocks.push({
            type: "image",
            source: { type: "base64", media_type: parsed.mediaType, data: parsed.data },
          });
        }
      }
      appendAnthropicMessage(messages, "user", [
        {
          type: "tool_result",
          tool_use_id: String(extra.tool_call_id ?? "call_0"),
          content:
            imgBlocks.length > 0
              ? [{ type: "text", text: maskedText }, ...imgBlocks]
              : maskedText,
        },
      ]);
    } else if (extra.role === "user" && typeof extra.content === "string" && extra.content) {
      appendAnthropicMessage(messages, "user", [
        { type: "text", text: maskSecretsForCloud(extra.content).text },
      ]);
    }
  }

  return messages;
}

interface AnthropicUsage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

async function streamAnthropicChat(
  params: StreamChatParams,
  caps: ProviderCapabilities,
): Promise<StreamChatResult> {
  const endpoint = buildAnthropicMessagesUrl(params.baseUrl);
  const t0 = Date.now();
  const useCache = params.cachePrompt !== false;
  const messages = buildAnthropicMessagesPayload(
    params.history,
    roundsFor(params, { emitUserImageMessages: false }),
    useCache,
  );

  const explicitEffort = params.reasoningEffort;
  const trimmedSystem = params.systemPrompt.trim();
  // Current models refuse temperature, top_p and top_k, and decide themselves how long to think
  const payload: Record<string, unknown> = {
    model: params.modelId?.trim() || "claude-sonnet-5-6",
    max_tokens: params.maxTokens > 0 ? params.maxTokens : 16384,
    ...(trimmedSystem
      ? {
          system: useCache
            ? [{ type: "text", text: maskSecretsForCloud(params.systemPrompt).text, ...CACHED }]
            : maskSecretsForCloud(params.systemPrompt).text,
        }
      : {}),
    // Without `display` the text of the thinking stays empty, and the wait looks like a hang
    ...(params.enableThinking && explicitEffort !== "none"
      ? { thinking: { type: "adaptive", display: "summarized" } }
      : {}),
    ...(params.enableThinking && explicitEffort && explicitEffort !== "none"
      ? { output_config: { effort: explicitEffort === "xhigh" ? "max" : explicitEffort } }
      : {}),
    ...(useCache ? CACHED : {}),
    stream: true,
    messages,
  };

  if (params.tools && params.tools.length > 0) {
    payload.tools = params.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
    if (params.noToolCalls) payload.tool_choice = { type: "none" };
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": (params.apiKey ?? "").trim(),
    "anthropic-version": "2023-06-01",
    ...caps.extraHeaders,
    ...params.extraHeaders,
  };

  const { response, errorBody } = await sendAccepted(sourceOf(params), payload, (body) =>
    fetchWithTransientRetry(endpoint, { method: "POST", headers, signal: params.signal, body }, params),
  );

  if (!response.ok) {
    throw new Error(describeHttpError(`Anthropic API HTTP ${response.status}`, errorBody));
  }

  const blocks = new Map<number, Record<string, unknown>>();
  const toolArgs = new Map<number, string>();
  let text = "";
  let outputTokens = 0;
  let usage: AnthropicUsage | undefined;
  let finishReason: string | undefined;
  let sawEnd = false;

  const append = (index: number, field: string, more: string) => {
    const block = blocks.get(index);
    if (block) blocks.set(index, { ...block, [field]: `${String(block[field] ?? "")}${more}` });
  };

  const processAnthropicLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data) return;
    let ev: {
      type?: string;
      index?: number;
      message?: { usage?: AnthropicUsage };
      content_block?: Record<string, unknown>;
      delta?: {
        type?: string;
        text?: string;
        thinking?: string;
        signature?: string;
        partial_json?: string;
        stop_reason?: string;
      };
      usage?: { output_tokens?: number };
    };
    try {
      ev = JSON.parse(data) as typeof ev;
    } catch {
      return;
    }
    if (ev.type === "error") {
      throw new Error(describeError(data) || "Anthropic stream error");
    }
    const index = ev.index ?? 0;
    if (ev.type === "message_stop" || ev.delta?.stop_reason) sawEnd = true;
    if (ev.type === "message_start") {
      usage = ev.message?.usage;
    } else if (ev.type === "content_block_start" && ev.content_block) {
      blocks.set(index, ev.content_block);
    } else if (ev.type === "content_block_delta" && ev.delta) {
      if (ev.delta.type === "text_delta" && ev.delta.text) {
        text += ev.delta.text;
        append(index, "text", ev.delta.text);
        params.onDelta({ content: ev.delta.text });
      } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
        append(index, "thinking", ev.delta.thinking);
        params.onDelta({ reasoning: ev.delta.thinking });
      } else if (ev.delta.type === "signature_delta" && ev.delta.signature) {
        append(index, "signature", ev.delta.signature);
      } else if (ev.delta.type === "input_json_delta" && ev.delta.partial_json) {
        toolArgs.set(index, (toolArgs.get(index) ?? "") + ev.delta.partial_json);
      }
    } else if (ev.type === "message_delta") {
      if (ev.usage?.output_tokens) outputTokens = ev.usage.output_tokens;
      if (ev.delta?.stop_reason) finishReason = ev.delta.stop_reason;
    }
  };

  if (response.body) {
    const idleMs = params.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    await consumeSseStream(response.body, idleMs, params.signal, processAnthropicLine);
  }
  const incomplete = Boolean(response.body) && !sawEnd;

  const wallMs = Date.now() - t0;
  const ordered = Array.from(blocks.entries()).sort(([a], [b]) => a - b);
  // Arguments of a reply that was cut off or refused may be half there
  const canRunTools =
    !incomplete &&
    !isCutOff(finishReason) &&
    !isRefusal(finishReason) &&
    finishReason !== "repetition_loop";
  const toolCalls: ToolCallRecord[] = canRunTools
    ? ordered
        .filter(([, block]) => block.type === "tool_use" && Boolean(block.name))
        .map(([index, block]) => ({
          id: String(block.id),
          name: String(block.name),
          args: toolArgs.get(index) || "{}",
        }))
    : [];
  const content = ordered
    // An empty text block is refused when it is sent back
    .filter(([, block]) => block.type !== "text" || String(block.text ?? "").trim())
    .map(([index, block]) =>
      block.type === "tool_use"
        ? { ...block, input: parseToolInput(toolArgs.get(index) ?? "") }
        : block,
    );

  return {
    metrics: {
      wallMs,
      promptN: usage
        ? (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
        : undefined,
      cacheN: usage?.cache_read_input_tokens || undefined,
      predictedN: outputTokens || undefined,
      predTps: outputTokens > 0 && wallMs > 0 ? outputTokens / (wallMs / 1000) : undefined,
    },
    toolCalls,
    assistantTurn: assistantTurnOf(text, toolCalls, {
      source: sourceOf(params),
      message: { role: "assistant", content },
    }),
    finishReason,
    structuredFinishReason: classifyFinishReason(finishReason, incomplete, toolCalls.length > 0),
    incomplete: incomplete || undefined,
  };
}

interface OpenAIReplyPart {
  content?: string | null;
  reasoning_content?: string;
  reasoning?: unknown;
  reasoning_details?: ReasoningDetail[];
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
    /** Gemini's thought signature. */
    extra_content?: unknown;
  }>;
}

/** Providers name the thinking text `reasoning_content` (DeepSeek, GLM), `reasoning` (OpenRouter, vLLM), or `reasoning_details` array blocks. */
function readReasoning(part: {
  reasoning_content?: string;
  reasoning?: unknown;
  reasoning_details?: ReasoningDetail[];
}): string | undefined {
  if (part.reasoning_content) return part.reasoning_content;
  if (typeof part.reasoning === "string" && part.reasoning) return part.reasoning;
  if (Array.isArray(part.reasoning_details) && part.reasoning_details.length > 0) {
    const joined = part.reasoning_details
      .map((d) =>
        typeof d.text === "string"
          ? d.text
          : typeof d.summary === "string"
            ? d.summary
            : "",
      )
      .filter(Boolean)
      .join("");
    if (joined) return joined;
  }
  return undefined;
}

export type DeclinedParam =
  | "temperature"
  | "max_tokens"
  | "thinking"
  | "output_config"
  | "reasoning_effort"
  | "min_p"
  | "repeat_penalty"
  | "presence_penalty";

/** Optional host persistence hook so learned `declinedParams` survive app restarts. */
export interface DeclinedParamStore {
  load: () => Record<string, string[]> | null;
  save: (snapshot: Record<string, string[]>) => void;
}

/** Settings a model turned down, so that its later requests leave them out. */
const declinedParams = new Map<string, Set<DeclinedParam>>();
let declinedStore: DeclinedParamStore | null = null;
let declinedHydrated = false;

export function configureDeclinedParamStore(store: DeclinedParamStore | null): void {
  declinedStore = store;
  declinedHydrated = false;
}

export function clearDeclinedParamsForTests(): void {
  declinedParams.clear();
  declinedHydrated = true;
}

function hydrateDeclinedParams(): void {
  if (declinedHydrated) return;
  declinedHydrated = true;
  const loaded = declinedStore?.load();
  if (!loaded) return;
  for (const [src, list] of Object.entries(loaded)) {
    if (Array.isArray(list) && list.length > 0) {
      declinedParams.set(src, new Set(list as DeclinedParam[]));
    }
  }
}

function persistDeclinedParams(): void {
  if (!declinedStore) return;
  const out: Record<string, string[]> = {};
  for (const [src, set] of declinedParams) {
    if (set.size > 0) out[src] = Array.from(set);
  }
  try {
    declinedStore.save(out);
  } catch {
    // ignore persistence failures
  }
}

function withoutDeclined(
  {
    temperature,
    max_tokens,
    thinking,
    output_config,
    reasoning_effort,
    min_p,
    repeat_penalty,
    presence_penalty,
    ...rest
  }: Record<string, unknown>,
  declined: Set<DeclinedParam>,
): Record<string, unknown> {
  return {
    ...rest,
    ...(declined.has("temperature") ? {} : { temperature }),
    ...(declined.has("thinking") ? {} : { thinking }),
    ...(declined.has("output_config") ? {} : { output_config }),
    ...(declined.has("reasoning_effort") ? {} : { reasoning_effort }),
    ...(declined.has("min_p") ? {} : { min_p }),
    ...(declined.has("repeat_penalty") ? {} : { repeat_penalty }),
    ...(declined.has("presence_penalty") ? {} : { presence_penalty }),
    ...(!declined.has("max_tokens")
      ? { max_tokens }
      : max_tokens === undefined
        ? {}
        : { max_completion_tokens: max_tokens }),
  };
}

/** Reasoning models take no `temperature`, and `max_tokens` only by its newer name. The error says which. */
function declinedIn(
  errorBody: string,
  payload: Record<string, unknown>,
  known: Set<DeclinedParam>,
): DeclinedParam | undefined {
  if (isContextOverflowError(errorBody)) return undefined;
  if (
    payload.max_tokens !== undefined &&
    !known.has("max_tokens") &&
    errorBody.includes("max_completion_tokens")
  ) {
    return "max_tokens";
  }
  if (
    !/(?:unknown|unsupported|unexpected|unrecognized|deprecated|not\s+(?:allowed|supported|valid|permitted)|only\s+the\s+default|only\s+[\d.]+\s+is\s+(?:allowed|supported)|invalid\b|extra_forbidden|additional\s+properties|cannot\s+be\s+set|(?:does|do)\s+not\s+support)/i.test(
      errorBody,
    )
  ) {
    return undefined;
  }
  return (
    [
      "temperature",
      "thinking",
      "output_config",
      "reasoning_effort",
      "min_p",
      "repeat_penalty",
      "presence_penalty",
    ] as const
  ).find(
    (name) =>
      payload[name] !== undefined && !known.has(name) && new RegExp(`\\b${name}\\b`).test(errorBody),
  );
}

function parseAnthropicMaxTokensCeiling(errorBody: string): number | null {
  const m = /max_tokens\s*:\s*\d+\s*>\s*(\d+)/i.exec(errorBody);
  if (!m?.[1]) return null;
  const limit = Number.parseInt(m[1], 10);
  return Number.isFinite(limit) && limit >= 256 ? limit : null;
}

const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_SHOWN_ERROR_CHARS = 160;

/** The body of a failed response, or as much of it as anybody could need. */
async function readErrorBody(response: Response, timeoutMs = 5_000): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => undefined);
      reject(new Error("error body timeout"));
    }, timeoutMs);
  });
  timedOut.catch(() => {});
  try {
    while (text.length < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await Promise.race([reader.read(), timedOut]);
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // What arrived before the connection broke still says something
  } finally {
    if (timer) clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return text.slice(0, MAX_ERROR_BODY_BYTES);
}

interface ErrorWords {
  messages: string[];
  codes: string[];
}

/** Innermost first: OpenRouter puts the error of the provider, itself JSON, into `metadata.raw`. */
const ERROR_PARTS = ["metadata", "raw", "error", "errors", "detail", "message", "msg"];
const ERROR_CODES = ["code", "type", "status", "reason"];
const PLAIN_CODES = new Set(["error", "invalid_request_error"]);

/** What a provider says about an error. The other fields of its answer may quote the request. */
function errorWords(value: unknown, depth = 0): ErrorWords {
  if (depth > 8) return { messages: [], codes: [] };
  if (typeof value === "string") {
    if (/^\s*[[{]/.test(value)) {
      try {
        const inner = errorWords(JSON.parse(value), depth + 1);
        if (inner.messages.length + inner.codes.length > 0) return inner;
      } catch {
        // Not JSON after all, or cut off
      }
    }
    return { messages: value.trim() ? [value.trim()] : [], codes: [] };
  }
  if (!value || typeof value !== "object") return { messages: [], codes: [] };
  const fields = value as Record<string, unknown>;
  const parts = (Array.isArray(value) ? value : ERROR_PARTS.map((key) => fields[key])).map((part) =>
    errorWords(part, depth + 1),
  );
  const own = Array.isArray(value) ? [] : ERROR_CODES.map((key) => fields[key]);
  return {
    messages: parts.flatMap((p) => p.messages),
    codes: [
      ...parts.flatMap((p) => p.codes),
      ...own.filter((code): code is string => typeof code === "string" && !PLAIN_CODES.has(code)),
    ],
  };
}

/**
 * The message for an error of a provider: short, but what is known by its words, such as a conversation
 * that is too long, stays recognizable when those words are cut off.
 */
function describeError(body: string, head = ""): string {
  const { messages, codes } = errorWords(body);
  const mask = (text: string) => maskSecretsForCloud(text).text.replace(/\s+/g, " ");
  const message = mask(messages.join(" – "));
  const code = mask(codes[0] ?? "").slice(0, MAX_SHOWN_ERROR_CHARS);
  const codeWords = code.replace(/_error$/, "").replaceAll("_", " ").toLowerCase();
  const isCodeSaid = message.includes(code) || message.toLowerCase().includes(codeWords);
  const shown = [
    head,
    message.length > MAX_SHOWN_ERROR_CHARS ? `${message.slice(0, MAX_SHOWN_ERROR_CHARS)}…` : message,
    isCodeSaid ? "" : `(${code})`,
  ];
  const said = shown.filter(Boolean).join(" ");
  const all = [head, ...messages, ...codes].join("\n");
  if (isContextOverflowError(all) && !isContextOverflowError(said)) return `${said} (context_length_exceeded)`;
  if (OUT_OF_CREDIT.test(all) && !OUT_OF_CREDIT.test(said)) return `${said} (insufficient_quota)`;
  return said;
}

const describeHttpError = (status: string, body: string): string =>
  body.trim() ? describeError(body, `${status}:`) : status;

/**
 * Sends a request, again without each setting the model turns down, and remembers those for the next one.
 * The body of a failed response is already read: it is `errorBody`.
 */
export async function sendAccepted(
  source: string,
  payload: Record<string, unknown>,
  send: (body: string) => Promise<Response>,
  mayDrop: (name: DeclinedParam, errorBody: string) => boolean = () => true,
): Promise<{ response: Response; errorBody: string }> {
  hydrateDeclinedParams();
  const declined = new Set(declinedParams.get(source));
  let currentPayload = payload;
  let clampedMaxTokens = false;
  while (true) {
    const response = await send(JSON.stringify(withoutDeclined(currentPayload, declined)));
    if (response.ok) {
      if (declined.size > 0) {
        const merged = new Set(declinedParams.get(source));
        for (const d of declined) merged.add(d);
        declinedParams.set(source, merged);
        persistDeclinedParams();
      }
      return { response, errorBody: "" };
    }
    const errorBody = await readErrorBody(response);
    if (response.status === 400 && !clampedMaxTokens && typeof currentPayload.max_tokens === "number") {
      const ceiling = parseAnthropicMaxTokensCeiling(errorBody);
      if (ceiling !== null && currentPayload.max_tokens > ceiling) {
        clampedMaxTokens = true;
        currentPayload = { ...currentPayload, max_tokens: ceiling };
        continue;
      }
    }
    const named =
      response.status === 400 ? declinedIn(errorBody, currentPayload, declined) : undefined;
    if (!named || !mayDrop(named, errorBody)) return { response, errorBody };
    declined.add(named);
  }
}

export type ReasoningDetail = Record<string, unknown>;

/** OpenRouter streams one thinking block in pieces; sent back, the pieces must be one block again. */
export function addReasoningDetail(all: ReasoningDetail[], next: ReasoningDetail): ReasoningDetail[] {
  const last = all.at(-1);
  const isPieceOfLast =
    last?.type === next.type && last?.index === next.index && next.type !== "reasoning.encrypted";
  if (!last || !isPieceOfLast) return [...all, next];
  const joined = { ...last };
  for (const [key, value] of Object.entries(next)) {
    if (value === null || value === undefined) continue;
    const isPiece = key === "text" || key === "summary";
    joined[key] = isPiece ? `${String(last[key] ?? "")}${String(value)}` : value;
  }
  return [...all.slice(0, -1), joined];
}

export async function streamChat(params: StreamChatParams): Promise<StreamChatResult> {
  const caps = resolveProviderCapabilities(params.baseUrl, {
    protocol: params.protocol,
    capabilities: params.capabilities,
  });
  if (params.route === "cloud" && caps.protocol === "anthropic") {
    return await streamAnthropicChat(params, caps);
  }
  const endpoint = buildChatUrl(params.baseUrl);
  const t0 = Date.now();

  const hasTools = Boolean(params.tools && params.tools.length > 0);
  const withReasoning =
    params.route === "cloud" && hasTools && Boolean(caps.requiresReasoningReplay);
  const past = joinUserTurns(params.history.filter((m) => !m.error)).map((m) =>
    withReasoning && m.role === "assistant"
      ? { ...toOpenAIMessage(m), reasoning_content: m.reasoning ?? "" }
      : toOpenAIMessage(m),
  );
  const rounds = roundsFor(params).map((m) =>
    withReasoning && m.role === "assistant" ? { reasoning_content: "", ...m } : m,
  );
  const marksCache =
    params.route === "cloud" &&
    params.cachePrompt !== false &&
    Boolean(caps.supportsOpenAiCacheControl) &&
    /^~?anthropic\//i.test(params.modelId?.trim() ?? "");
  const trimmedSystem = params.systemPrompt.trim();
  const system = trimmedSystem ? { role: "system", content: params.systemPrompt } : null;
  const rawMessages: Array<Record<string, unknown>> = [
    ...(system ? [marksCache ? withCacheMark(system) : system] : []),
    // Everything before the newest question is the same next time; the question itself is not
    ...past.map((m, i) => (marksCache && i === past.length - 2 ? withCacheMark(m) : m)),
    // Rolling cache breakpoint on the latest completed tool-loop round so multi-step agents stay cached
    ...rounds.map((m, i) => (marksCache && i === rounds.length - 1 ? withCacheMark(m) : m)),
  ];
  const messages =
    params.route === "cloud" ? rawMessages.map(sanitizeCloudMessage) : rawMessages;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...caps.extraHeaders,
    ...params.extraHeaders,
  };
  if (params.route === "cloud" && params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const payload: Record<string, unknown> = {
    model: params.route === "cloud" ? params.modelId?.trim() || "gpt-6.2-sol" : "local",
    stream: true,
    ...(typeof params.temperature === "number" ? { temperature: params.temperature } : {}),
    max_tokens: params.maxTokens > 0 ? params.maxTokens : undefined,
    ...(marksCache ? CACHED : {}),
    messages,
  };

  if (params.route === "local") {
    payload.cache_prompt = params.cachePrompt;
    payload.chat_template_kwargs = { enable_thinking: params.enableThinking };
    if (params.reasoningEffort) {
      payload.reasoning_effort =
        params.reasoningEffort === "xhigh" ? "high" : params.reasoningEffort;
    }
    if (typeof params.minP === "number") payload.min_p = params.minP;
    if (typeof params.repeatPenalty === "number") payload.repeat_penalty = params.repeatPenalty;
    if (typeof params.presencePenalty === "number") payload.presence_penalty = params.presencePenalty;
  } else if (params.reasoningEffort && params.reasoningEffort !== "none") {
    payload.reasoning_effort = params.reasoningEffort;
  }

  if (params.strictJson) {
    payload.response_format = { type: "json_object" };
  }

  if (hasTools) {
    payload.tools = params.tools;
    payload.tool_choice = params.noToolCalls ? "none" : "auto";
  }

  const source = sourceOf(params);
  const { response, errorBody } = await sendAccepted(source, payload, (body) =>
    fetchWithTransientRetry(endpoint, { method: "POST", headers, signal: params.signal, body }, params),
  );

  if (!response.ok) {
    const prefix = params.route === "cloud" ? "Cloud API" : "llama-server";
    throw new Error(describeHttpError(`${prefix} HTTP ${response.status}`, errorBody));
  }

  let timings: LlamaTimings | undefined;
  let finishReason: string | undefined;
  const toolAcc = new Map<
    string,
    { order: number; id: string; hasExplicitId: boolean; name: string; args: string; extra?: unknown }
  >();
  let text = "";
  let reasoningContent: string | undefined;
  let reasoningDetails: ReasoningDetail[] = [];
  const takeParts = (part: OpenAIReplyPart) => {
    text += part.content ?? "";
    if (typeof part.reasoning_content === "string") {
      reasoningContent = (reasoningContent ?? "") + part.reasoning_content;
    }
    if (Array.isArray(part.reasoning_details)) {
      reasoningDetails = part.reasoning_details.reduce(addReasoningDetail, reasoningDetails);
    }
    const reasoning = readReasoning(part);
    if (part.content || reasoning) params.onDelta({ content: part.content ?? undefined, reasoning });
  };
  const slotToKey = new Map<number, string>();
  let latestToolKey: string | null = null;
  let nextToolOrder = 0;
  let streamChunkError: string | null = null;
  // Some providers send only one of the two, so either will do
  let sawEnd = false;
  const repGuard =
    (params.detectRepetitionLoop ?? params.route === "local") ? createRepetitionGuard() : null;

  const processOpenAiLine = (rawLine: string): boolean | void => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") sawEnd = true;
    if (!data || data === "[DONE]") return;

    try {
      const chunk = JSON.parse(data) as {
        error?: unknown;
        choices?: Array<{
          finish_reason?: string | null;
          delta?: OpenAIReplyPart;
        }>;
        timings?: LlamaTimings;
      };
      if (chunk.error) {
        streamChunkError = describeError(data) || "Upstream stream error";
        return false;
      }
      if (chunk.choices?.[0]?.finish_reason) {
        finishReason = chunk.choices[0].finish_reason;
        sawEnd = true;
      }
      const delta = chunk.choices?.[0]?.delta;
      if (delta) {
        takeParts(delta);
        if (repGuard && delta.content && repGuard.push(delta.content)) {
          finishReason = "repetition_loop";
          sawEnd = true;
          return false;
        }
      }
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          let key: string;
          if (tc.id) {
            const existingSlotKey = typeof tc.index === "number" ? slotToKey.get(tc.index) : undefined;
            if (existingSlotKey && toolAcc.get(existingSlotKey)?.hasExplicitId === false) {
              key = existingSlotKey;
            } else {
              key = `id:${tc.id}`;
            }
            if (typeof tc.index === "number") slotToKey.set(tc.index, key);
          } else if (typeof tc.index === "number") {
            key = slotToKey.get(tc.index) ?? `slot:${tc.index}`;
            slotToKey.set(tc.index, key);
          } else {
            key = latestToolKey ?? `synth:${nextToolOrder}`;
          }
          latestToolKey = key;
          const prev = toolAcc.get(key) ?? {
            order: nextToolOrder++,
            id: tc.id || `call_${crypto.randomUUID()}`,
            hasExplicitId: Boolean(tc.id),
            name: "",
            args: "",
          };
          if (tc.extra_content) prev.extra = tc.extra_content;
          if (tc.id) {
            prev.id = tc.id;
            prev.hasExplicitId = true;
          }
          if (tc.function?.name && !(prev.name && tc.function.name === prev.name)) {
            prev.name += tc.function.name;
          }
          if (tc.function?.arguments) prev.args += tc.function.arguments;
          toolAcc.set(key, prev);
        }
      }
      if (chunk.timings) {
        timings = chunk.timings;
      }
    } catch {
      // Ignore partial or keepalive chunks
    }
  };

  if (response.body) {
    const idleMs = params.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    await consumeSseStream(response.body, idleMs, params.signal, processOpenAiLine);
  } else {
    const json = (await response.json()) as {
      choices?: Array<{
        message?: OpenAIReplyPart;
      }>;
      timings?: LlamaTimings;
    };
    const msg = json.choices?.[0]?.message;
    if (msg) takeParts(msg);
    if (msg?.tool_calls) {
      msg.tool_calls.forEach((tc, idx) => {
        toolAcc.set(`msg:${idx}`, {
          order: idx,
          id: tc.id || `call_${crypto.randomUUID()}`,
          hasExplicitId: Boolean(tc.id),
          name: tc.function?.name ?? "",
          args: tc.function?.arguments ?? "",
          extra: tc.extra_content,
        });
      });
    }
    timings = json.timings;
  }

  if (streamChunkError) {
    throw new Error(streamChunkError);
  }
  const incomplete = Boolean(response.body) && !sawEnd;

  const canRunTools =
    !incomplete &&
    !isCutOff(finishReason) &&
    !isRefusal(finishReason) &&
    finishReason !== "repetition_loop";
  const calls = Array.from(toolAcc.values())
    .sort((a, b) => a.order - b.order)
    .filter((tc) => canRunTools && Boolean(tc.name));
  const toolCalls: ToolCallRecord[] = calls.map(({ id, name, args }) => ({ id, name, args }));
  const plainTurn = assistantTurnOf(text, toolCalls);

  return {
    metrics: {
      wallMs: Date.now() - t0,
      promptMs: timings?.prompt_ms,
      promptN: timings?.prompt_n,
      cacheN: timings?.cache_n,
      predictedN: timings?.predicted_n,
      predTps: timings?.predicted_per_second,
      draftN: timings?.draft_n,
      draftAccepted: timings?.draft_n_accepted,
    },
    toolCalls,
    assistantTurn: plainTurn && {
      ...plainTurn,
      replay: {
        source,
        message: {
          ...plainTurn,
          tool_calls: calls.map(({ id, name, args, extra }) => ({
            id,
            type: "function",
            function: { name, arguments: args },
            ...(extra ? { extra_content: extra } : {}),
          })),
          ...(reasoningContent === undefined ? {} : { reasoning_content: reasoningContent }),
          ...(reasoningDetails.length > 0 ? { reasoning_details: reasoningDetails } : {}),
        },
      },
    },
    finishReason,
    structuredFinishReason: classifyFinishReason(finishReason, incomplete, toolCalls.length > 0),
    incomplete: incomplete || undefined,
  };
}
