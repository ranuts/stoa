import { encodeToolMediaResult, isValidToolImageDataUrl } from "@stoa/inference";
import pkg from "../package.json";
import type { OpenAIToolDef } from "./harness";
import {
  registerMcpToolAnnotations,
  type McpToolAnnotations,
} from "./harness/tools/registry";

/** Identity sent in every MCP `initialize` handshake. */
export const MCP_CLIENT_INFO = { name: "stoa", version: pkg.version };

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

/** Per server. What one request carries is limited again by `selectToolsForTurn`, more tightly for local models. */
export const MAX_MCP_TOOLS = 24;

/** How many tools of all connected services together a local model gets in one request. */
export const LOCAL_MODEL_MCP_TOOLS = 8;

/** The tools of a server that Stoa uses, without the ones the user turned off. */
export function pickMcpTools(
  listed: Array<Partial<McpToolInfo>>,
  disabled: string[] = [],
): { tools: McpToolInfo[]; leftOutTools: number } {
  const wanted = listed.filter(
    (t): t is Partial<McpToolInfo> & { name: string } => Boolean(t.name) && !disabled.includes(t.name ?? ""),
  );
  return {
    tools: wanted.slice(0, MAX_MCP_TOOLS).map((t) => ({
      name: t.name,
      description: t.description ?? "MCP tool",
      inputSchema: t.inputSchema ?? { type: "object", properties: {} },
      ...(t.annotations ? { annotations: t.annotations } : {}),
    })),
    leftOutTools: Math.max(0, wanted.length - MAX_MCP_TOOLS),
  };
}

/** Gives the token for the next request. `refused` is one the server just answered 401 to. */
export interface McpTokenSource {
  (refused?: string): Promise<string | undefined>;
  /** Gives no more tokens and saves none, not even one that is on its way. */
  close?: () => void;
}

/** The user disconnected a server while it was being connected. */
export class McpClosedError extends Error {
  constructor() {
    super("Disconnected");
    this.name = "McpClosedError";
  }
}

export interface McpHttpClient {
  url: string;
  headers: Record<string, string>;
  token: McpTokenSource;
  /** Named by the server in its answer to `initialize`. */
  sessionId: string | null;
  /** Coalesces concurrent 404 session re-initializations on the same client. */
  reinitPromise?: Promise<{ serverInfo?: { name?: string } }> | null;
}

export function createMcpHttpClient(
  url: string,
  token: McpTokenSource,
  headers: Record<string, string> = {},
): McpHttpClient {
  return { url, headers, token, sessionId: null };
}

/** How long any tool of a service may take. Whoever runs the tool counts it; the service has no shorter limit of its own. */
export const TOOL_CALL_TIMEOUT_MS = 60_000;

/** Ends what the model reads about a call of which nobody knows whether it was carried out. */
export const MAY_HAVE_RUN = "It may still have been carried out: check that before you try it again.";

export interface McpToolResult {
  isError?: boolean;
  content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
}

/** What the model reads. Begins with "Error" when the tool did not do its work, which marks the step as failed. */
export function mcpResultText(toolName: string, result: McpToolResult): string {
  const texts: string[] = [];
  const images: string[] = [];
  for (const item of result.content ?? []) {
    if (typeof item.text === "string" && item.text) {
      texts.push(item.text);
    } else if (item.type === "image" && typeof item.data === "string" && item.data) {
      const mime = typeof item.mimeType === "string" && /^image\/[a-z0-9.+-]+$/i.test(item.mimeType)
        ? item.mimeType
        : "image/png";
      const dataUrl = item.data.startsWith("data:image/") ? item.data : `data:${mime};base64,${item.data}`;
      if (isValidToolImageDataUrl(dataUrl)) {
        images.push(dataUrl);
      }
    }
  }
  const text = texts.join("\n");
  if (result.isError) {
    const shown = text || JSON.stringify(result);
    return `Error: MCP tool ${toolName} failed: ${shown}`;
  }
  const summary = text || (images.length > 0 ? `[Captured ${images.length} image(s) from ${toolName}]` : JSON.stringify(result));
  return images.length > 0 ? encodeToolMediaResult(summary, images) : summary;
}

/** Tells the server that nobody waits for this request any more. */
export const cancelledNotice = (requestId: number): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/cancelled",
    params: { requestId, reason: "The client stopped waiting" },
  });

let rpcId = 1;

const MAX_REDIRECTS = 3;

/** Follows redirects only within the server the token belongs to. */
async function mcpPost(url: string, init: RequestInit): Promise<Response> {
  let target = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(target.href, { ...init, method: "POST", redirect: "manual" });
    const location = res.status === 307 || res.status === 308 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => undefined);
    const next = new URL(location, target);
    if (next.origin !== target.origin) throw new Error(`MCP redirects to another server: ${next.origin}`);
    target = next;
  }
  throw new Error("MCP redirects too often");
}

/** Sends one message; a refused token is replaced once. */
/** The request did not go out, or the server turned it away. */
class McpNotSentError extends Error {}

async function beforeSending<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    throw new McpNotSentError(err instanceof Error ? err.message : String(err));
  }
}

async function sendMcp(client: McpHttpClient, body: string, signal: AbortSignal): Promise<Response> {
  const post = async (token: string | undefined) => {
    // Getting the token may have taken longer than anyone waits
    signal.throwIfAborted();
    return mcpPost(client.url, {
      headers: {
        ...client.headers,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(client.sessionId ? { "Mcp-Session-Id": client.sessionId } : {}),
      },
      signal,
      body,
    });
  };
  const token = await beforeSending(() => client.token());
  const res = await post(token);
  if (res.status !== 401 || !token) return res;
  const renewed = await beforeSending(() => client.token(token));
  if (!renewed || renewed === token) return res;
  await res.body?.cancel().catch(() => undefined);
  return post(renewed);
}

function extractSseJsonRpc(
  framesText: string,
  reqId: number,
): { matched: string | null; fallback: string | null } {
  const frames = framesText.replaceAll("\r\n", "\n").split(/\n\n+/);
  let matched: string | null = null;
  let fallback: string | null = null;
  for (const frame of frames) {
    const dataLines = frame
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""));
    if (dataLines.length === 0) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as { id?: unknown; result?: unknown; error?: unknown };
      if (parsed.id === reqId) {
        matched = payload;
        break;
      }
      if (parsed.result !== undefined || parsed.error !== undefined) {
        fallback = payload;
      }
    } catch {
      // ignore non-JSON SSE keepalive/comment payloads
    }
  }
  return { matched, fallback };
}

const MAX_MCP_RESPONSE_BYTES = 8 * 1024 * 1024;

async function readLimitedText(res: Response, maxBytes = MAX_MCP_RESPONSE_BYTES): Promise<string> {
  if (!res.body) {
    const raw = await res.text();
    if (raw.length > maxBytes) throw new Error("MCP response too large");
    return raw;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let out = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error("MCP response too large");
        }
        out += decoder.decode(value, { stream: true });
      }
      if (done) {
        out += decoder.decode();
        return out;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function readSseRpcPayload(res: Response, reqId: number): Promise<string> {
  if (!res.body) {
    const raw = await res.text();
    if (raw.length > MAX_MCP_RESPONSE_BYTES) throw new Error("MCP SSE response too large");
    const { matched, fallback } = extractSseJsonRpc(raw, reqId);
    return matched ?? fallback ?? raw;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let totalBytes = 0;
  let lastFallback: string | null = null;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_MCP_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error("MCP SSE response too large");
        }
        buf += decoder.decode(value, { stream: true });
      }
      let sepMatch = /\r?\n\r?\n/.exec(buf);
      while (sepMatch) {
        const frame = buf.slice(0, sepMatch.index);
        buf = buf.slice(sepMatch.index + sepMatch[0].length);
        const { matched, fallback } = extractSseJsonRpc(frame, reqId);
        if (matched) {
          await reader.cancel().catch(() => undefined);
          return matched;
        }
        if (fallback) lastFallback = fallback;
        sepMatch = /\r?\n\r?\n/.exec(buf);
      }
      if (done) {
        buf += decoder.decode();
        const { matched, fallback } = extractSseJsonRpc(buf, reqId);
        return matched ?? fallback ?? lastFallback ?? buf;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** Without `caller`, which ends the request when it aborts, the server has 20 seconds to answer. */
async function mcpRpc<T>(
  client: McpHttpClient,
  method: string,
  params: Record<string, unknown>,
  caller?: AbortSignal,
): Promise<T> {
  const ac = new AbortController();
  const signal = caller ?? ac.signal;
  const timer = caller ? undefined : setTimeout(() => ac.abort(), 20_000);
  let rawJsonText: string;
  let ct = "";
  const reqId = rpcId++;
  const onCancel = () =>
    void sendMcp(client, cancelledNotice(reqId), AbortSignal.timeout(5_000))
      .then((res) => res.body?.cancel())
      .catch(() => undefined);
  caller?.addEventListener("abort", onCancel, { once: true });
  try {
    const body = JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params });
    let res = await sendMcp(client, body, signal);
    if (res.status === 404 && client.sessionId && method !== "initialize") {
      await res.body?.cancel().catch(() => undefined);
      // The server forgot this session; coalesce concurrent 404 re-initializations
      if (!client.reinitPromise) {
        const p = startMcpSession(client).finally(() => {
          if (client.reinitPromise === p) client.reinitPromise = null;
        });
        client.reinitPromise = p;
      }
      await beforeSending(() => raceWithAbort(client.reinitPromise!, signal));
      res = await sendMcp(client, body, signal);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`MCP HTTP ${res.status}`);
    }
    if (method === "initialize") client.sessionId = res.headers.get("mcp-session-id");
    ct = res.headers.get("content-type") ?? "";
    rawJsonText = ct.includes("text/event-stream")
      ? await readSseRpcPayload(res, reqId)
      : await readLimitedText(res);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", onCancel);
  }
  if (
    !ct.includes("text/event-stream") &&
    (rawJsonText.startsWith("event:") || rawJsonText.startsWith("data:"))
  ) {
    const { matched, fallback } = extractSseJsonRpc(rawJsonText, reqId);
    if (matched) rawJsonText = matched;
    else if (fallback) rawJsonText = fallback;
  }
  const json = JSON.parse(rawJsonText) as {
    result?: T;
    error?: { code?: number; message?: string };
  };
  if (json.error) {
    throw new Error(`MCP error: ${json.error.message ?? json.error.code ?? "unknown"}`);
  }
  if (json.result === undefined) {
    throw new Error("MCP empty result");
  }
  return json.result;
}

async function startMcpSession(
  client: McpHttpClient,
  signal?: AbortSignal,
): Promise<{ serverInfo?: { name?: string } }> {
  client.sessionId = null;
  const init = await mcpRpc<{ serverInfo?: { name?: string } }>(
    client,
    "initialize",
    {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: MCP_CLIENT_INFO,
    },
    signal,
  );
  const initialized = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
  // Only strict servers need this, and those refuse the next request without it
  await sendMcp(client, initialized, signal ?? AbortSignal.timeout(5_000)).catch(() => undefined);
  return init;
}

/** Starts a session on a Streamable HTTP MCP server and lists its tools. */
export async function openMcpServer(
  client: McpHttpClient,
  disabledTools: string[] = [],
): Promise<{ serverName: string; tools: McpToolInfo[]; leftOutTools: number }> {
  const init = await startMcpSession(client);
  const listed = await mcpRpc<{ tools?: Array<Partial<McpToolInfo>> }>(client, "tools/list", {});
  return {
    serverName: init.serverInfo?.name ?? "MCP Server",
    ...pickMcpTools(listed.tools ?? [], disabledTools),
  };
}

/** Waits until the server answers or `signal` aborts. */
export async function callMcpHttpTool(
  client: McpHttpClient,
  realName: string,
  rawArgs: string,
  signal: AbortSignal,
): Promise<string> {
  let args: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON args for MCP tool ${realName}`;
    }
  }

  try {
    const params = { name: realName, arguments: args };
    return mcpResultText(realName, await mcpRpc<McpToolResult>(client, "tools/call", params, signal));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // Anything but the server's own refusal, such as a broken connection, leaves open what it did
    const isRefused = err instanceof McpNotSentError || /^MCP (?:error|HTTP 4\d\d)/.test(reason);
    return `Error: MCP tool ${realName} failed: ${reason}${isRefused ? "" : `. ${MAY_HAVE_RUN}`}`;
  }
}
