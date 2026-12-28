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

export interface McpServerConnection {
  url: string;
  serverName: string;
  tools: McpToolInfo[];
  /** Tools the server offers beyond `MAX_MCP_TOOLS`. */
  leftOutTools: number;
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
}

export function createMcpHttpClient(
  url: string,
  token: McpTokenSource,
  headers: Record<string, string> = {},
): McpHttpClient {
  return { url, headers, token, sessionId: null };
}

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
async function sendMcp(client: McpHttpClient, body: string, signal: AbortSignal): Promise<Response> {
  const post = (token: string | undefined) =>
    mcpPost(client.url, {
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
  const token = await client.token();
  const res = await post(token);
  if (res.status !== 401 || !token) return res;
  const renewed = await client.token(token);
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

async function readSseRpcPayload(res: Response, reqId: number): Promise<string> {
  if (!res.body) {
    const raw = await res.text();
    const { matched, fallback } = extractSseJsonRpc(raw, reqId);
    return matched ?? fallback ?? raw;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let lastFallback: string | null = null;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) buf += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      let sepIdx = buf.indexOf("\n\n");
      while (sepIdx >= 0) {
        const frame = buf.slice(0, sepIdx);
        buf = buf.slice(sepIdx + 2);
        const { matched, fallback } = extractSseJsonRpc(frame, reqId);
        if (matched) {
          await reader.cancel().catch(() => undefined);
          return matched;
        }
        if (fallback) lastFallback = fallback;
        sepIdx = buf.indexOf("\n\n");
      }
      if (done) {
        buf += decoder.decode().replaceAll("\r\n", "\n");
        const { matched, fallback } = extractSseJsonRpc(buf, reqId);
        return matched ?? fallback ?? lastFallback ?? buf;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function mcpRpc<T>(
  client: McpHttpClient,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 20_000,
): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let rawJsonText: string;
  let ct = "";
  const reqId = rpcId++;
  try {
    const body = JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params });
    let res = await sendMcp(client, body, ac.signal);
    if (res.status === 404 && client.sessionId && method !== "initialize") {
      await res.body?.cancel().catch(() => undefined);
      // The server forgot this session
      await startMcpSession(client);
      res = await sendMcp(client, body, ac.signal);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`MCP HTTP ${res.status}`);
    }
    if (method === "initialize") client.sessionId = res.headers.get("mcp-session-id");
    ct = res.headers.get("content-type") ?? "";
    rawJsonText = ct.includes("text/event-stream")
      ? await readSseRpcPayload(res, reqId)
      : await res.text();
  } finally {
    clearTimeout(timer);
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

async function startMcpSession(client: McpHttpClient): Promise<{ serverInfo?: { name?: string } }> {
  client.sessionId = null;
  const init = await mcpRpc<{ serverInfo?: { name?: string } }>(client, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: MCP_CLIENT_INFO,
  });
  const initialized = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
  // Only strict servers need this, and those refuse the next request without it
  await sendMcp(client, initialized, AbortSignal.timeout(5_000)).catch(() => undefined);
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

/** The one server connected from the list of apps. */
let appClient: McpHttpClient | null = null;
/** The one that may take its place. */
let openingClient: McpHttpClient | null = null;

export async function connectMcpServer(
  rawUrl: string,
  auth?: string | McpTokenSource,
): Promise<McpServerConnection> {
  const url = rawUrl.trim();
  if (!url) throw new Error("MCP URL is required");
  const token: McpTokenSource =
    typeof auth === "function" ? auth : async () => auth?.trim() || undefined;
  const client = createMcpHttpClient(url, token);
  openingClient?.token.close?.();
  openingClient = client;
  try {
    const opened = await openMcpServer(client).finally(() => {
      if (openingClient !== client) throw new McpClosedError();
    });
    appClient?.token.close?.();
    appClient = client;
    return { url, ...opened };
  } catch (err) {
    token.close?.();
    throw err;
  } finally {
    if (openingClient === client) openingClient = null;
  }
}

/** Drops the connection, also one being opened, together with the token it holds. */
export function disconnectMcpServer(): void {
  for (const client of [appClient, openingClient]) client?.token.close?.();
  appClient = null;
  openingClient = null;
}

export function mcpToolsToOpenAI(tools: McpToolInfo[]): OpenAIToolDef[] {
  return tools.map((t) => {
    const prefixed = `mcp__${t.name}`;
    registerMcpToolAnnotations(prefixed, t.annotations);
    return {
      type: "function",
      function: {
        name: prefixed,
        description: t.description,
        parameters: t.inputSchema,
      },
    };
  });
}

export async function callMcpTool(
  url: string,
  prefixedName: string,
  rawArgs: string,
): Promise<string> {
  if (appClient?.url !== url) return "Error: this MCP server is not connected any more.";
  return callMcpHttpTool(appClient, prefixedName.replace(/^mcp__/, ""), rawArgs);
}

export async function callMcpHttpTool(
  client: McpHttpClient,
  realName: string,
  rawArgs: string,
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
    const result = await mcpRpc<{
      content?: Array<{ type?: string; text?: string }>;
    }>(client, "tools/call", { name: realName, arguments: args });
    const text = (result.content ?? [])
      .map((c) => c.text ?? "")
      .filter(Boolean)
      .join("\n");
    return text || JSON.stringify(result);
  } catch (err) {
    return `MCP tool ${realName} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
