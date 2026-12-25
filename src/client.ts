import type { OpenAIToolDef } from "./harness";
import type { ChatMessage, RouteTarget, ServerStatus, ToolCallRecord, TurnMetrics } from "./types";

function normalizeBaseUrl(raw: string, fallback = "http://127.0.0.1:8080"): string {
  return raw.trim().replace(/\/+$/, "") || fallback;
}

function buildChatUrl(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  if (clean.endsWith("/v1")) return `${clean}/chat/completions`;
  if (clean.endsWith("/chat/completions")) return clean;
  return `${clean}/v1/chat/completions`;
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
  onDelta: (patch: { content?: string; reasoning?: string }) => void;
}

export interface StreamChatResult {
  metrics: TurnMetrics;
  toolCalls: ToolCallRecord[];
  finishReason?: string;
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

async function streamAnthropicChat(params: StreamChatParams): Promise<StreamChatResult> {
  const endpoint = buildAnthropicMessagesUrl(params.baseUrl);
  const t0 = Date.now();

  const messages: Array<Record<string, unknown>> = [];
  for (const m of params.history.filter((msg) => !msg.error)) {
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
      if (m.content) blocks.push({ type: "text", text: m.content });
      messages.push({ role: "user", content: blocks });
    } else if (m.role === "user" || m.role === "assistant") {
      messages.push({ role: m.role, content: m.content });
    }
  }

  // Fold any tool-result extraMessages as user text blocks for multi-step compatibility
  for (const extra of params.extraMessages ?? []) {
    if (extra.role === "tool" && typeof extra.content === "string") {
      messages.push({
        role: "user",
        content: `[Tool Result (${String(extra.tool_call_id ?? "")})]\n${extra.content}`,
      });
    } else if (extra.role === "assistant" && typeof extra.content === "string" && extra.content) {
      messages.push({ role: "assistant", content: extra.content });
    }
  }

  const payload: Record<string, unknown> = {
    model: params.modelId?.trim() || "claude-sonnet-4-20250514",
    max_tokens: params.maxTokens > 0 ? params.maxTokens : 16384,
    temperature: params.temperature,
    system: params.systemPrompt,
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

  const response = await fetch(endpoint, {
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

  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        try {
          const ev = JSON.parse(data) as {
            type?: string;
            index?: number;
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
          if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
            const idx = ev.index ?? toolAcc.size;
            toolAcc.set(idx, {
              id: ev.content_block.id || `call_${idx}`,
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
        } catch {
          // ignore keepalive / partial chunks
        }
      }
    }
  }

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
    toolCalls,
    finishReason,
  };
}

export async function streamChat(params: StreamChatParams): Promise<StreamChatResult> {
  if (params.route === "cloud" && isAnthropicEndpoint(params.baseUrl)) {
    return await streamAnthropicChat(params);
  }
  const endpoint = buildChatUrl(params.baseUrl);
  const t0 = Date.now();

  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: params.systemPrompt },
    ...params.history.filter((m) => !m.error).map(toOpenAIMessage),
    ...(params.extraMessages ?? []),
  ];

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

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    signal: params.signal,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const prefix = params.route === "cloud" ? "Cloud API" : "llama-server";
    throw new Error(`${prefix} HTTP ${response.status}${body ? `: ${body.slice(0, 120)}` : ""}`);
  }

  let timings: LlamaTimings | undefined;
  let finishReason: string | undefined;
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();

  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;

        try {
          const chunk = JSON.parse(data) as {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string;
                reasoning_content?: string;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            timings?: LlamaTimings;
          };
          if (chunk.choices?.[0]?.finish_reason) {
            finishReason = chunk.choices[0].finish_reason;
          }
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content || delta?.reasoning_content) {
            params.onDelta({
              content: delta.content,
              reasoning: delta.reasoning_content,
            });
          }
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const prev = toolAcc.get(idx) ?? {
                id: tc.id || `call_${idx}`,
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
      }
    }
  } else {
    const json = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string;
          reasoning_content?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      timings?: LlamaTimings;
    };
    const msg = json.choices?.[0]?.message;
    if (msg?.content || msg?.reasoning_content) {
      params.onDelta({
        content: msg.content,
        reasoning: msg.reasoning_content,
      });
    }
    if (msg?.tool_calls) {
      msg.tool_calls.forEach((tc, idx) => {
        toolAcc.set(idx, {
          id: tc.id || `call_${idx}`,
          name: tc.function?.name ?? "",
          args: tc.function?.arguments ?? "",
        });
      });
    }
    timings = json.timings;
  }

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
    toolCalls,
    finishReason,
  };
}
