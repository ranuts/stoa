import type { IncomingMessage, ServerResponse } from "node:http";
import { addReasoningDetail, type ReasoningDetail } from "@stoa/inference/client";
import { tellHost } from "./host.ts";
import { isCloudReady, router } from "./settings.ts";
import { estimateInputTokens } from "./token-count.ts";
import { issueToolId, type OpenAiMessage, rememberTurn, type ToolTurn, withReplay } from "./tool-replay.ts";
import {
  abortWhenClientLeaves,
  cloudTargets,
  failoverTargets,
  isAnthropicBaseUrl,
  isAnthropicUpstream,
  isRetryableStatus,
  localTarget,
  maskOutboundPayload,
  pipeBody,
  postChat,
  type Target,
} from "./upstream.ts";
import { errorText, readJsonObject, sendJson } from "./util.ts";

/** Fields are optional because they come from another program. */
interface AnthropicBlock {
  type?: string;
  text?: unknown;
  source?: { type?: string; data?: string; media_type?: string; url?: string };
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
}

interface AnthropicRequest {
  model: string;
  system: string | AnthropicBlock[];
  messages: Array<{ role?: string; content?: string | AnthropicBlock[] } | null>;
  max_tokens: number;
  temperature: number;
  top_p?: number;
  stop_sequences?: string[];
  tool_choice?: { type?: string; name?: string };
  stream: boolean;
  tools: Array<{ name: string; description?: string; input_schema?: unknown }>;
}

interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
}

interface OpenAiToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
  /** Gemini's thought signature. */
  extra_content?: unknown;
}

interface OpenAiReplyPart {
  content?: string;
  tool_calls?: OpenAiToolCall[];
  reasoning_content?: string;
  reasoning_details?: ReasoningDetail[];
}

interface OpenAiReply {
  usage?: OpenAiUsage;
  error?: { message?: string };
  choices?: Array<{
    message?: OpenAiReplyPart;
    delta?: OpenAiReplyPart;
    finish_reason?: string | null;
  }>;
}

const apiError = (message: string) => ({ type: "error", error: { type: "api_error", message } });

const toStopReason = (finish: string | null | undefined) =>
  finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn";

const toUsage = (usage: OpenAiUsage | null | undefined) => ({
  input_tokens: usage?.prompt_tokens || 0,
  output_tokens: usage?.completion_tokens || 0,
});

function toImagePart(blk: AnthropicBlock) {
  const src = blk.source;
  const url =
    src?.type === "base64" && src.data
      ? `data:${src.media_type || "image/png"};base64,${src.data}`
      : src?.type === "url"
        ? src.url
        : "";
  return url ? { type: "image_url", image_url: { url } } : null;
}

const blocksOf = (content: unknown): AnthropicBlock[] =>
  Array.isArray(content) ? content.filter((b) => b && typeof b === "object") : [];

function toOpenAiMessages(messages: Partial<AnthropicRequest>["messages"]): OpenAiMessage[] {
  const out: OpenAiMessage[] = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (typeof m?.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    const texts: string[] = [];
    const images: Array<ReturnType<typeof toImagePart>> = [];
    const toolCalls: NonNullable<OpenAiMessage["tool_calls"]> = [];
    for (const blk of blocksOf(m?.content)) {
      if (blk.type === "text" && typeof blk.text === "string") texts.push(blk.text);
      else if (blk.type === "image") images.push(toImagePart(blk));
      else if (blk.type === "tool_use") {
        toolCalls.push({
          id: blk.id || `call_${toolCalls.length}`,
          type: "function",
          function: { name: blk.name || "", arguments: JSON.stringify(blk.input || {}) },
        });
      } else if (blk.type === "tool_result") {
        const parts = blocksOf(blk.content);
        images.push(...parts.filter((p) => p.type === "image").map(toImagePart));
        out.push({
          role: "tool",
          tool_call_id: blk.tool_use_id || "call_0",
          content:
            typeof blk.content === "string"
              ? blk.content
              : parts
                  .filter((p) => p.type !== "image")
                  .map((p) => p.text ?? JSON.stringify(p))
                  .join("\n"),
        });
      }
    }
    const text = texts.join("\n");
    const imageParts = images.filter((p) => p !== null);
    if (toolCalls.length > 0) out.push({ role: "assistant", content: text || null, tool_calls: toolCalls });
    else if (imageParts.length > 0) {
      out.push({ role: m?.role, content: [...(text ? [{ type: "text", text }] : []), ...imageParts] });
    } else if (text) out.push({ role: m?.role, content: text });
  }
  return out;
}

function toOpenAiRequest(parsed: Partial<AnthropicRequest>) {
  const system =
    typeof parsed.system === "string"
      ? parsed.system
      : blocksOf(parsed.system)
          .map((b) => (typeof b.text === "string" ? b.text : ""))
          .filter(Boolean)
          .join("\n");
  const hasTools = Array.isArray(parsed.tools) && parsed.tools.length > 0;
  const rawMaxTokens = Number(parsed.max_tokens);
  const maxTokens =
    Number.isFinite(rawMaxTokens) && rawMaxTokens > 0 ? Math.floor(rawMaxTokens) : 4096;
  const openAiToolChoice = (() => {
    const tc = parsed.tool_choice;
    if (!tc || typeof tc !== "object") return undefined;
    if (tc.type === "auto") return "auto";
    if (tc.type === "any") return "required";
    if (tc.type === "none") return "none";
    if (tc.type === "tool" && typeof tc.name === "string" && tc.name.trim()) {
      return { type: "function", function: { name: tc.name.trim() } };
    }
    return undefined;
  })();
  const stopSeqs =
    Array.isArray(parsed.stop_sequences) && parsed.stop_sequences.length > 0
      ? parsed.stop_sequences.filter((s): s is string => typeof s === "string" && s.length > 0)
      : undefined;
  return {
    messages: [
      ...(system.trim() ? [{ role: "system", content: system }] : []),
      ...toOpenAiMessages(parsed.messages),
    ],
    max_tokens: maxTokens,
    ...(typeof parsed.temperature === "number" ? { temperature: parsed.temperature } : {}),
    ...(typeof parsed.top_p === "number" ? { top_p: parsed.top_p } : {}),
    ...(stopSeqs && stopSeqs.length > 0 ? { stop: stopSeqs } : {}),
    stream: Boolean(parsed.stream),
    ...(parsed.stream ? { stream_options: { include_usage: true } } : {}),
    ...(hasTools
      ? {
          tools: parsed.tools?.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: t.description || "",
              parameters: t.input_schema || { type: "object" },
            },
          })),
          ...(openAiToolChoice !== undefined ? { tool_choice: openAiToolChoice } : {}),
        }
      : {}),
  };
}

const anthropicMessagesUrl = (base: string) =>
  base.endsWith("/messages") ? base : `${base}${base.endsWith("/v1") ? "" : "/v1"}/messages`;

function postToAnthropic(
  url: string,
  req: IncomingMessage,
  body: Partial<AnthropicRequest>,
  signal: AbortSignal,
): Promise<Response> {
  const betaHeader = req.headers["anthropic-beta"];
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": router.cloudKey,
      "anthropic-version": String(req.headers["anthropic-version"] || "2023-06-01"),
      ...(typeof betaHeader === "string" && betaHeader.trim() ? { "anthropic-beta": betaHeader } : {}),
    },
    body: JSON.stringify(maskOutboundPayload(body)),
    signal,
  });
}

/** Sends the request as it is to Anthropic itself; false when another provider should try. */
async function passThrough(
  req: IncomingMessage,
  res: ServerResponse,
  body: Partial<AnthropicRequest>,
  signal: AbortSignal,
): Promise<boolean> {
  const base = router.cloudUpstream;
  const t0 = Date.now();
  try {
    const upstream = await postToAnthropic(anthropicMessagesUrl(base), req, body, signal);
    const hasOpenAiFailover = failoverTargets().some((t) => !isAnthropicBaseUrl(t.baseUrl));
    if (isRetryableStatus(upstream.status) && hasOpenAiFailover) {
      await upstream.body?.cancel().catch(() => {});
      tellHost({
        __stoa_metric: {
          baseUrl: base,
          route: "cloud",
          ok: false,
          status: upstream.status,
          latencyMs: Date.now() - t0,
          error: `HTTP ${upstream.status}`,
        },
      });
      return false;
    }
    tellHost({
      __stoa_metric: {
        baseUrl: base,
        route: "cloud",
        ok: upstream.ok,
        status: upstream.status,
        latencyMs: Date.now() - t0,
        ...(upstream.ok ? {} : { error: `HTTP ${upstream.status}` }),
      },
    });
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "application/json",
      "X-Stoa-Route": "cloud",
    });
    await pipeBody(upstream, res);
  } catch (err) {
    if (!signal.aborted) {
      tellHost({
        __stoa_metric: {
          baseUrl: base,
          route: "cloud",
          ok: false,
          latencyMs: Date.now() - t0,
          error: errorText(err).slice(0, 140),
        },
      });
    }
    if (res.headersSent || signal.aborted) res.end();
    else if (failoverTargets().some((t) => !isAnthropicBaseUrl(t.baseUrl))) return false;
    else sendJson(res, 502, apiError(errorText(err)));
  }
  return true;
}

async function fetchFirstWorking(
  targets: Target[],
  request: ReturnType<typeof toOpenAiRequest>,
  signal: AbortSignal,
) {
  for (const [i, t] of targets.entries()) {
    const isLast = i === targets.length - 1;
    const messages = withReplay(request.messages, t, request.tools !== undefined);
    const payload = { ...request, messages, model: t.model };
    const t0 = Date.now();
    try {
      const upstream = await postChat(t, payload, signal);
      if (!isLast && isRetryableStatus(upstream.status)) {
        await upstream.body?.cancel().catch(() => {});
        tellHost({
          __stoa_metric: {
            baseUrl: t.baseUrl,
            route: t.route,
            ok: false,
            status: upstream.status,
            latencyMs: Date.now() - t0,
            error: `HTTP ${upstream.status}`,
          },
        });
        continue;
      }
      tellHost({
        __stoa_metric: {
          baseUrl: t.baseUrl,
          route: t.route,
          ok: upstream.ok,
          status: upstream.status,
          latencyMs: Date.now() - t0,
          ...(upstream.ok ? {} : { error: `HTTP ${upstream.status}` }),
        },
      });
      return { upstream, target: t };
    } catch (err) {
      if (!signal.aborted) {
        tellHost({
          __stoa_metric: {
            baseUrl: t.baseUrl,
            route: t.route,
            ok: false,
            latencyMs: Date.now() - t0,
            error: errorText(err).slice(0, 140),
          },
        });
      }
      if (isLast || signal.aborted) throw err;
    }
  }
  throw new Error("No provider is set up");
}

/** Names the tool calls of one reply, and keeps what its provider wants back with them. */
interface ToolLedger {
  issueId: (upstreamId: string | undefined) => string;
  remember: (turn: ToolTurn) => void;
}

function toAnthropicMessage(id: string, model: string, data: OpenAiReply, ledger: ToolLedger) {
  const choice = data.choices?.[0];
  const content: object[] = choice?.message?.content ? [{ type: "text", text: choice.message.content }] : [];
  const turn: ToolTurn = {
    reasoning: choice?.message?.reasoning_content,
    reasoningDetails: choice?.message?.reasoning_details ?? [],
    calls: [],
  };
  for (const tc of choice?.message?.tool_calls ?? []) {
    const callId = ledger.issueId(tc.id);
    turn.calls.push({ id: callId, upstreamId: tc.id, extra: tc.extra_content });
    let input: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(tc.function?.arguments || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        input = parsed as Record<string, unknown>;
      }
    } catch {
      // The model wrote broken JSON; the client sees a call without arguments
    }
    content.push({ type: "tool_use", id: callId, name: tc.function?.name || "", input });
  }
  ledger.remember(turn);
  const hasToolCalls = (choice?.message?.tool_calls?.length ?? 0) > 0;
  return {
    id,
    type: "message",
    role: "assistant",
    model,
    content: content.length > 0 ? content : [{ type: "text", text: "" }],
    stop_reason:
      hasToolCalls && choice?.finish_reason !== "length"
        ? "tool_use"
        : toStopReason(choice?.finish_reason),
    usage: toUsage(data.usage),
  };
}

type Emit = (event: string, data: object) => void;

/** Rewrites an OpenAI stream as Anthropic events. Throws when the upstream reports an error inside the stream, or stops midway. */
async function translateStream(
  body: ReadableStream<Uint8Array>,
  id: string,
  model: string,
  emit: Emit,
  ledger: ToolLedger,
): Promise<void> {
  const send = (type: string, data: object) => emit(type, { type, ...data });
  send("message_start", {
    message: { id, type: "message", role: "assistant", model, content: [], usage: toUsage(null) },
  });
  let stopReason = "end_turn";
  let upstreamError = "";
  let usage: OpenAiUsage | null = null;
  let nextIndex = 0;
  let textIndex = -1;
  const toolIndexes = new Map<number, number>();
  const toolCalls = new Map<number, ToolTurn["calls"][number]>();
  const keysById = new Map<string, number>();
  const lastKeys = new Map<number, number>();
  let callCount = 0;
  let latestKey: number | undefined;
  let reasoning: string | undefined;
  let reasoningDetails: ReasoningDetail[] = [];
  // Some providers send only one of finish_reason and [DONE], so either will do
  let hasEnded = false;

  /**
   * Which call a piece belongs to. Some providers leave out `index` or give every call index 0, so a new id with a name
   * starts a call too. A piece without an id, or with one already seen, continues its call.
   */
  const keyOf = (tc: OpenAiToolCall): number => {
    const slot = typeof tc.index === "number" ? tc.index : -1;
    const slotId = tc.id ? `${slot}:${tc.id}` : "";
    const last = lastKeys.get(slot) ?? (slot === -1 && !tc.id ? latestKey : undefined);
    const isNew = last === undefined || (slotId && Boolean(toolCalls.get(last)?.upstreamId) && tc.function?.name);
    const key = keysById.get(slotId) ?? (isNew ? callCount++ : last);
    if (slotId) keysById.set(slotId, key);
    lastKeys.set(slot, key);
    latestKey = key;
    return key;
  };

  const onToolCall = (tc: OpenAiToolCall) => {
    const key = keyOf(tc);
    let index = toolIndexes.get(key);
    if (index === undefined) {
      if (textIndex !== -1) {
        send("content_block_stop", { index: textIndex });
        textIndex = -1;
      }
      index = nextIndex++;
      toolIndexes.set(key, index);
      const call: ToolTurn["calls"][number] = { id: ledger.issueId(tc.id) };
      toolCalls.set(key, call);
      send("content_block_start", {
        index,
        content_block: {
          type: "tool_use",
          id: call.id,
          name: tc.function?.name || "tool",
          input: {},
        },
      });
    }
    const seen = toolCalls.get(key);
    if (seen && tc.id) seen.upstreamId ||= tc.id;
    if (seen && tc.extra_content) seen.extra = tc.extra_content;
    const args = tc.function?.arguments;
    if (args) send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: args } });
  };

  const onLine = (rawLine: string) => {
    const line = rawLine.trim();
    const payload = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (payload === "[DONE]") hasEnded = true;
    if (!payload || payload === "[DONE]") return;
    let chunk: OpenAiReply | null;
    try {
      chunk = JSON.parse(payload) as OpenAiReply | null;
    } catch {
      return;
    }
    if (chunk?.usage) usage = chunk.usage;
    if (chunk?.error) upstreamError = String(chunk.error.message || "Upstream error");
    const choice = chunk?.choices?.[0];
    if (typeof choice?.delta?.reasoning_content === "string") {
      reasoning = (reasoning ?? "") + choice.delta.reasoning_content;
    }
    if (Array.isArray(choice?.delta?.reasoning_details)) {
      reasoningDetails = choice.delta.reasoning_details.reduce(addReasoningDetail, reasoningDetails);
    }
    if (choice?.delta?.content) {
      if (textIndex === -1) {
        textIndex = nextIndex++;
        send("content_block_start", { index: textIndex, content_block: { type: "text", text: "" } });
      }
      send("content_block_delta", { index: textIndex, delta: { type: "text_delta", text: choice.delta.content } });
    }
    for (const tc of choice?.delta?.tool_calls ?? []) onToolCall(tc);
    if (choice?.finish_reason) {
      stopReason = toStopReason(choice.finish_reason);
      hasEnded = true;
    }
  };

  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    const lines = (buf + decoder.decode(chunk, { stream: true })).split("\n");
    buf = lines.pop() ?? "";
    lines.forEach(onLine);
  }
  // The last event may arrive without a trailing newline
  onLine(buf + decoder.decode());

  if (upstreamError) throw new Error(upstreamError);
  if (!hasEnded) throw new Error("The provider stopped sending before the reply was complete");
  // Before the client learns that the reply is complete and sends the next request
  ledger.remember({ reasoning, reasoningDetails, calls: [...toolCalls.values()] });
  if (textIndex !== -1) send("content_block_stop", { index: textIndex });
  for (const index of toolIndexes.values()) send("content_block_stop", { index });
  const finalStopReason =
    toolIndexes.size > 0 && stopReason !== "max_tokens" ? "tool_use" : stopReason;
  send("message_delta", { delta: { stop_reason: finalStopReason }, usage: toUsage(usage) });
  send("message_stop", {});
}

const sendInvalidBody = (res: ServerResponse) =>
  sendJson(res, 400, {
    type: "error",
    error: { type: "invalid_request_error", message: "Invalid JSON body" },
  });

/** Which side answers the request, and the model it asks for with the router's own names resolved. */
function chooseRoute(req: IncomingMessage, requested: string | undefined) {
  const lowerModel = String(requested || "").trim().toLowerCase();
  const isAlias = !lowerModel || lowerModel === "stoa-cloud" || lowerModel === "cloud" || lowerModel.startsWith("stoa/");
  const forceCloud =
    req.headers["x-stoa-route"] === "cloud" ||
    ["stoa-cloud", "cloud", "stoa/auto", "stoa/code", "stoa/reasoning"].includes(lowerModel) ||
    lowerModel.startsWith("claude-");
  const useCloud = forceCloud && isCloudReady();
  const isAnthropic = isAnthropicUpstream();
  const usesRouterModel =
    useCloud && (isAlias || (isAnthropic ? lowerModel === "auto" : lowerModel.startsWith("claude-")));
  return { useCloud, isAnthropic, model: usesRouterModel ? router.cloudModel : requested };
}

/** /v1/messages/count_tokens. Only Anthropic can count; for every other model the answer is a local guess. */
export async function handleCountTokens(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonObject<AnthropicRequest>(req);
  if (!parsed) {
    sendInvalidBody(res);
    return;
  }
  const { useCloud, isAnthropic, model } = chooseRoute(req, parsed.model);
  if (!useCloud || !isAnthropic) {
    sendJson(res, 200, { input_tokens: estimateInputTokens(parsed) });
    return;
  }
  const ac = abortWhenClientLeaves(res);
  try {
    const url = `${anthropicMessagesUrl(router.cloudUpstream)}/count_tokens`;
    const upstream = await postToAnthropic(url, req, { ...parsed, model }, ac.signal);
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "application/json",
      "X-Stoa-Route": "cloud",
    });
    await pipeBody(upstream, res);
  } catch (err) {
    if (res.headersSent || ac.signal.aborted) res.end();
    else sendJson(res, 502, apiError(errorText(err)));
  }
}

/** Anthropic Messages API (/v1/messages) for Claude Code and Anthropic SDK clients. */
export async function handleAnthropicMessages(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonObject<AnthropicRequest>(req);
  if (!parsed) {
    sendInvalidBody(res);
    return;
  }

  const { useCloud, isAnthropic, model: routedModel } = chooseRoute(req, parsed.model);
  if (useCloud) parsed.model = routedModel;

  const ac = abortWhenClientLeaves(res);
  if (useCloud && isAnthropic && (await passThrough(req, res, parsed, ac.signal))) return;

  const request = toOpenAiRequest(parsed);
  const targets = !useCloud
    ? [localTarget(String(parsed.model || "local"))]
    : isAnthropic
      ? failoverTargets().filter((t) => !isAnthropicBaseUrl(t.baseUrl))
      : cloudTargets(String(parsed.model || router.cloudModel)).filter(
          (t) => !isAnthropicBaseUrl(t.baseUrl),
        );
  if (targets.length === 0) {
    sendJson(res, 502, apiError("No OpenAI-compatible failover target available"));
    return;
  }
  const emit: Emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try {
    const { upstream, target } = await fetchFirstWorking(targets, request, ac.signal);
    const ledger: ToolLedger = {
      issueId: (upstreamId) => issueToolId(target, upstreamId, request.messages),
      remember: (turn) => rememberTurn(target, turn),
    };
    if (!upstream.ok) {
      const errTxt = await upstream.text().catch(() => "");
      sendJson(res, upstream.status, apiError(errTxt || `HTTP ${upstream.status}`));
      return;
    }
    const id = `msg_${Date.now().toString(36)}`;
    const model = String(parsed.model || targets[0].model);
    if (!request.stream || !upstream.body) {
      const reply = toAnthropicMessage(id, model, (await upstream.json()) as OpenAiReply, ledger);
      sendJson(res, 200, reply, { "X-Stoa-Route": target.route });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Stoa-Route": target.route,
    });
    await translateStream(upstream.body, id, model, emit, ledger);
    res.end();
  } catch (err) {
    if (ac.signal.aborted || res.destroyed || res.writableEnded) return;
    if (!res.headersSent) sendJson(res, 502, apiError(errorText(err)));
    else {
      emit("error", apiError(errorText(err)));
      res.end();
    }
  }
}
