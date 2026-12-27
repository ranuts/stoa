import type { OpenAIToolDef } from "./harness";
import { maskSecretsForCloud } from "./secret-mask";
import type { ChatMessage, RouteTarget, ServerStatus, ToolCallRecord, TurnMetrics } from "./types";

function normalizeBaseUrl(raw: string, fallback = "http://127.0.0.1:8080"): string {
  return raw.trim().replace(/\/+$/, "") || fallback;
}

/**
 * Appends `/v1` unless the base URL already ends in a version segment
 * (`/v1`, GLM's `/v4`, Gemini's `/v1beta`).
 */
export function versionedApiBase(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  return /\/v\d+(?:(?:alpha|beta|preview)\d*)?$/i.test(clean) ? clean : `${clean}/v1`;
}

export function buildChatUrl(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  if (clean.endsWith("/chat/completions")) return clean;
  return `${versionedApiBase(clean)}/chat/completions`;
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

export async function restoreKvSlot(baseUrl: string, filename: string): Promise<boolean> {
  const url = normalizeBaseUrl(baseUrl);
  try {
    const res = await fetchWithTimeout(
      `${url}/slots/0?action=restore`,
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
  systemPrompt: string;
  history: ChatMessage[];
  extraMessages?: Array<Record<string, unknown>>;
  enableThinking: boolean;
  cachePrompt: boolean;
  strictJson?: boolean;
  tools?: OpenAIToolDef[];
  maxTokens: number;
  temperature: number;
  signal: AbortSignal;
  /** Optional per-chunk idle timeout in ms (defaults to 90_000) to abort stalled SSE streams. */
  streamIdleTimeoutMs?: number;
  onDelta: (patch: { content?: string; reasoning?: string }) => void;
}

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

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

  const stallPromise =
    Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0
      ? new Promise<never>((_, reject) => {
          stallReject = reject;
        })
      : null;

  const armWatchdog = () => {
    if (!stallReject) return;
    clearWatchdog();
    idleTimer = setTimeout(() => {
      cancelReader();
      stallReject?.(
        new Error(`Stream stalled: no data received for ${Math.round(idleTimeoutMs / 1000)}s`),
      );
    }, idleTimeoutMs);
  };

  const onAbort = () => {
    clearWatchdog();
    cancelReader();
    stallReject?.(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
  };

  if (signal.aborted) {
    cancelReader();
    reader.releaseLock();
    throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
  }
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      armWatchdog();
      const readRes = stallPromise
        ? await Promise.race([reader.read(), stallPromise])
        : await reader.read();
      clearWatchdog();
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
  /** The answer broke off: nothing said it was finished. Its tool calls may be cut, so none are passed on. */
  incomplete?: boolean;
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

export function isAnthropicEndpoint(baseUrl: string): boolean {
  return baseUrl.trim().toLowerCase().includes("anthropic.com");
}

function buildAnthropicMessagesUrl(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl, "https://api.anthropic.com/v1");
  if (clean.endsWith("/messages")) return clean;
  if (clean.endsWith("/v1")) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

function parseDataUrlBase64(dataUrl: string): { mediaType: string; data: string } | null {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mediaType: m[1], data: m[2] };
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
  } else if (Array.isArray(out.content)) {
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

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2,
): Promise<Response> {
  let attempt = 0;
  while (true) {
    const res = await fetch(url, init);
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

export function buildAnthropicMessagesPayload(
  history: ChatMessage[],
  extraMessages: Array<Record<string, unknown>> = [],
): Array<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = [];
  for (const m of history.filter((msg) => !msg.error)) {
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

  for (const extra of extraMessages) {
    if (extra.role === "assistant") {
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
          let inputObj: Record<string, unknown> = {};
          try {
            const parsed = JSON.parse(tc.function?.arguments || "{}") as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              inputObj = sanitizeJsonValue(parsed) as Record<string, unknown>;
            }
          } catch {
            // fallback to empty object
          }
          blocks.push({
            type: "tool_use",
            id: tc.id || `call_${blocks.length}`,
            name,
            input: inputObj,
          });
        }
      }
      appendAnthropicMessage(messages, "assistant", blocks);
    } else if (extra.role === "tool" && typeof extra.content === "string") {
      appendAnthropicMessage(messages, "user", [
        {
          type: "tool_result",
          tool_use_id: String(extra.tool_call_id ?? "call_0"),
          content: maskSecretsForCloud(extra.content).text,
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

async function streamAnthropicChat(params: StreamChatParams): Promise<StreamChatResult> {
  const endpoint = buildAnthropicMessagesUrl(params.baseUrl);
  const t0 = Date.now();
  const messages = buildAnthropicMessagesPayload(params.history, params.extraMessages);

  const payload: Record<string, unknown> = {
    model: params.modelId?.trim() || "claude-sonnet-4-20250514",
    max_tokens: params.maxTokens > 0 ? params.maxTokens : 16384,
    temperature: params.temperature,
    system: maskSecretsForCloud(params.systemPrompt).text,
    stream: true,
    messages,
  };

  if (params.tools && params.tools.length > 0) {
    payload.tools = params.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
  }

  const response = await fetchWithTransientRetry(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": (params.apiKey ?? "").trim(),
      "anthropic-version": "2023-06-01",
    },
    signal: params.signal,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Anthropic API HTTP ${response.status}${body ? `: ${body.slice(0, 120)}` : ""}`);
  }

  const toolAcc = new Map<number, { id: string; name: string; args: string }>();
  let outputTokens = 0;
  let finishReason: string | undefined;
  let sawEnd = false;

  const processAnthropicLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data) return;
    let ev: {
      type?: string;
      index?: number;
      error?: { type?: string; message?: string };
      content_block?: { type?: string; id?: string; name?: string };
      delta?: {
        type?: string;
        text?: string;
        thinking?: string;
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
      throw new Error(ev.error?.message || ev.error?.type || "Anthropic stream error");
    }
    if (ev.type === "message_stop" || ev.delta?.stop_reason) sawEnd = true;
    if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
      const idx = ev.index ?? toolAcc.size;
      toolAcc.set(idx, {
        id: ev.content_block.id || `call_${crypto.randomUUID()}`,
        name: ev.content_block.name ?? "",
        args: "",
      });
    } else if (ev.type === "content_block_delta" && ev.delta) {
      if (ev.delta.type === "text_delta" && ev.delta.text) {
        params.onDelta({ content: ev.delta.text });
      } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
        params.onDelta({ reasoning: ev.delta.thinking });
      } else if (ev.delta.type === "input_json_delta" && ev.delta.partial_json) {
        const idx = ev.index ?? 0;
        const prev = toolAcc.get(idx);
        if (prev) prev.args += ev.delta.partial_json;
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
  const toolCalls: ToolCallRecord[] = Array.from(toolAcc.entries())
    .sort(([a], [b]) => a - b)
    .map(([, tc]) => ({ id: tc.id, name: tc.name, args: tc.args || "{}" }))
    .filter((tc) => Boolean(tc.name));

  return {
    metrics: {
      wallMs,
      predictedN: outputTokens || undefined,
      predTps: outputTokens > 0 && wallMs > 0 ? outputTokens / (wallMs / 1000) : undefined,
    },
    toolCalls: incomplete ? [] : toolCalls,
    finishReason,
    incomplete: incomplete || undefined,
  };
}

/** Providers name the thinking text `reasoning_content` (DeepSeek, GLM) or `reasoning` (OpenRouter, vLLM). */
function readReasoning(part: { reasoning_content?: string; reasoning?: unknown }): string | undefined {
  if (part.reasoning_content) return part.reasoning_content;
  return typeof part.reasoning === "string" && part.reasoning ? part.reasoning : undefined;
}

export async function streamChat(params: StreamChatParams): Promise<StreamChatResult> {
  if (params.route === "cloud" && isAnthropicEndpoint(params.baseUrl)) {
    return await streamAnthropicChat(params);
  }
  const endpoint = buildChatUrl(params.baseUrl);
  const t0 = Date.now();

  const rawMessages: Array<Record<string, unknown>> = [
    { role: "system", content: params.systemPrompt },
    ...params.history.filter((m) => !m.error).map(toOpenAIMessage),
    ...(params.extraMessages ?? []),
  ];
  const messages =
    params.route === "cloud" ? rawMessages.map(sanitizeCloudMessage) : rawMessages;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (params.route === "cloud" && params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const payload: Record<string, unknown> = {
    model: params.route === "cloud" ? params.modelId?.trim() || "gpt-4o-mini" : "local",
    stream: true,
    temperature: params.temperature,
    ...(params.maxTokens > 0 ? { max_tokens: params.maxTokens } : {}),
    messages,
  };

  if (params.route === "local") {
    payload.cache_prompt = params.cachePrompt;
    payload.chat_template_kwargs = { enable_thinking: params.enableThinking };
  }

  if (params.strictJson) {
    payload.response_format = { type: "json_object" };
  }

  if (params.tools && params.tools.length > 0) {
    payload.tools = params.tools;
    payload.tool_choice = "auto";
  }

  const response = await fetchWithTransientRetry(
    endpoint,
    {
      method: "POST",
      headers,
      signal: params.signal,
      body: JSON.stringify(payload),
    },
    params.route === "cloud" ? 2 : 0,
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const prefix = params.route === "cloud" ? "Cloud API" : "llama-server";
    throw new Error(`${prefix} HTTP ${response.status}${body ? `: ${body.slice(0, 120)}` : ""}`);
  }

  let timings: LlamaTimings | undefined;
  let finishReason: string | undefined;
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();
  const toolIdToIdx = new Map<string, number>();
  let nextSyntheticToolIdx = 0;
  let streamChunkError: string | null = null;
  // Some providers send only one of the two, so either will do
  let sawEnd = false;

  const processOpenAiLine = (rawLine: string): boolean | void => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") sawEnd = true;
    if (!data || data === "[DONE]") return;

    try {
      const chunk = JSON.parse(data) as {
        error?: { message?: string } | string;
        choices?: Array<{
          finish_reason?: string | null;
          delta?: {
            content?: string;
            reasoning_content?: string;
            reasoning?: unknown;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        timings?: LlamaTimings;
      };
      if (chunk.error) {
        streamChunkError =
          typeof chunk.error === "string"
            ? chunk.error
            : chunk.error.message || "Upstream stream error";
        return false;
      }
      if (chunk.choices?.[0]?.finish_reason) {
        finishReason = chunk.choices[0].finish_reason;
        sawEnd = true;
      }
      const delta = chunk.choices?.[0]?.delta;
      const reasoning = delta ? readReasoning(delta) : undefined;
      if (delta?.content || reasoning) {
        params.onDelta({ content: delta?.content, reasoning });
      }
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          let idx: number;
          if (typeof tc.index === "number") {
            idx = tc.index;
          } else if (tc.id && toolIdToIdx.has(tc.id)) {
            idx = toolIdToIdx.get(tc.id)!;
          } else if (tc.id) {
            idx = nextSyntheticToolIdx++;
            toolIdToIdx.set(tc.id, idx);
          } else {
            idx = Math.max(0, nextSyntheticToolIdx - 1);
          }
          const prev = toolAcc.get(idx) ?? {
            id: tc.id || `call_${crypto.randomUUID()}`,
            name: "",
            args: "",
          };
          if (tc.id) prev.id = tc.id;
          if (tc.function?.name) prev.name += tc.function.name;
          if (tc.function?.arguments) prev.args += tc.function.arguments;
          toolAcc.set(idx, prev);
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
        message?: {
          content?: string;
          reasoning_content?: string;
          reasoning?: unknown;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      timings?: LlamaTimings;
    };
    const msg = json.choices?.[0]?.message;
    const reasoning = msg ? readReasoning(msg) : undefined;
    if (msg?.content || reasoning) {
      params.onDelta({ content: msg?.content, reasoning });
    }
    if (msg?.tool_calls) {
      msg.tool_calls.forEach((tc, idx) => {
        toolAcc.set(idx, {
          id: tc.id || `call_${crypto.randomUUID()}`,
          name: tc.function?.name ?? "",
          args: tc.function?.arguments ?? "",
        });
      });
    }
    timings = json.timings;
  }

  if (streamChunkError) {
    throw new Error(streamChunkError);
  }
  const incomplete = Boolean(response.body) && !sawEnd;

  const toolCalls: ToolCallRecord[] = Array.from(toolAcc.entries())
    .sort(([a], [b]) => a - b)
    .map(([, tc]) => ({ id: tc.id, name: tc.name, args: tc.args }))
    .filter((tc) => Boolean(tc.name));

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
    toolCalls: incomplete ? [] : toolCalls,
    finishReason,
    incomplete: incomplete || undefined,
  };
}
