import type { ChatMessage, RouteTarget, ServerStatus, TurnMetrics } from "./types";

function normalizeBaseUrl(raw: string, fallback = "http://127.0.0.1:8080"): string {
  return raw.trim().replace(/\/+$/, "") || fallback;
}

function buildChatUrl(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  if (clean.endsWith("/v1")) return `${clean}/chat/completions`;
  if (clean.endsWith("/chat/completions")) return clean;
  return `${clean}/v1/chat/completions`;
}

export async function checkServerHealth(baseUrl: string): Promise<ServerStatus> {
  const url = normalizeBaseUrl(baseUrl);
  try {
    const healthRes = await fetch(`${url}/health`);
    if (!healthRes.ok) {
      return {
        state: "offline",
        modelName: "Unavailable",
        detail: `HTTP ${healthRes.status}`,
      };
    }

    let modelName = "llama-server";
    try {
      const modelsRes = await fetch(`${url}/v1/models`);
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
  enableThinking: boolean;
  cachePrompt: boolean;
  maxTokens: number;
  temperature: number;
  signal: AbortSignal;
  onDelta: (patch: { content?: string; reasoning?: string }) => void;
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

function toOpenAIMessage(m: ChatMessage): {
  role: string;
  content: string | OpenAIContentPart[];
} {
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

export async function streamChat(params: StreamChatParams): Promise<TurnMetrics> {
  const endpoint = buildChatUrl(params.baseUrl);
  const t0 = Date.now();

  const messages = [
    { role: "system", content: params.systemPrompt },
    ...params.history.filter((m) => !m.error).map(toOpenAIMessage),
  ];

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (params.route === "cloud" && params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const payload: Record<string, unknown> = {
    model: params.route === "cloud" ? params.modelId?.trim() || "gpt-4o-mini" : "local",
    stream: true,
    temperature: params.temperature,
    max_tokens: params.maxTokens,
    messages,
  };

  if (params.route === "local") {
    payload.cache_prompt = params.cachePrompt;
    payload.chat_template_kwargs = { enable_thinking: params.enableThinking };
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
              delta?: {
                content?: string;
                reasoning_content?: string;
              };
            }>;
            timings?: LlamaTimings;
          };
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content || delta?.reasoning_content) {
            params.onDelta({
              content: delta.content,
              reasoning: delta.reasoning_content,
            });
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
        message?: { content?: string; reasoning_content?: string };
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
    timings = json.timings;
  }

  return {
    wallMs: Date.now() - t0,
    promptMs: timings?.prompt_ms,
    promptN: timings?.prompt_n,
    cacheN: timings?.cache_n,
    predictedN: timings?.predicted_n,
    predTps: timings?.predicted_per_second,
    draftN: timings?.draft_n,
    draftAccepted: timings?.draft_n_accepted,
  };
}
