import pkg from "../package.json";
import type { OpenAIToolDef } from "./harness";

/** Identity sent in every MCP `initialize` handshake. */
export const MCP_CLIENT_INFO = { name: "stoa", version: pkg.version };

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerConnection {
  url: string;
  serverName: string;
  tools: McpToolInfo[];
  authToken?: string;
}

const MAX_ACTIVE_MCP_TOOLS = 4; // Combined with 4 built-in tools -> stays <= 8 total for 9B/12B reliability.
let rpcId = 1;

const MAX_REDIRECTS = 3;

/** Follows redirects only within the server the token belongs to. */
async function mcpPost(url: string, init: RequestInit): Promise<Response> {
  let target = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(target.href, { ...init, method: "POST", redirect: "manual" });
    const location = res.status === 307 || res.status === 308 ? res.headers.get("location") : null;
    if (!location) return res;
    const next = new URL(location, target);
    if (next.origin !== target.origin) throw new Error(`MCP redirects to another server: ${next.origin}`);
    target = next;
  }
  throw new Error("MCP redirects too often");
}

async function mcpRpc<T>(
  url: string,
  method: string,
  params?: Record<string, unknown>,
  authToken?: string,
  timeoutMs = 20_000,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (authToken?.trim()) {
    headers.Authorization = `Bearer ${authToken.trim()}`;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let rawJsonText: string;
  let ct = "";
  try {
    const res = await mcpPost(url, {
      headers,
      signal: ac.signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method,
        ...(params ? { params } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status}`);
    }
    ct = res.headers.get("content-type") ?? "";
    rawJsonText = await res.text();
  } finally {
    clearTimeout(timer);
  }
  if (
    ct.includes("text/event-stream") ||
    rawJsonText.startsWith("event:") ||
    rawJsonText.startsWith("data:")
  ) {
    const dataLines = rawJsonText
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length > 0) {
      rawJsonText = dataLines[dataLines.length - 1];
    }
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

/**
 * Connects to a standard Streamable HTTP MCP server, completes the initialize
 * handshake, and fetches up to 4 curated tools.
 */
export async function connectMcpServer(
  rawUrl: string,
  authToken?: string,
): Promise<McpServerConnection> {
  const url = rawUrl.trim();
  if (!url) throw new Error("MCP URL is required");
  const cleanToken = authToken?.trim() || undefined;

  const init = await mcpRpc<{ serverInfo?: { name?: string } }>(
    url,
    "initialize",
    {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: MCP_CLIENT_INFO,
    },
    cleanToken,
  );

  // Send JSON-RPC notification `notifications/initialized` (best-effort; strict MCP servers require it)
  try {
    const notifHeaders: Record<string, string> = { "Content-Type": "application/json" };
    if (cleanToken) notifHeaders.Authorization = `Bearer ${cleanToken}`;
    await mcpPost(url, {
      headers: notifHeaders,
      signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
  } catch {
    // non-fatal for servers that do not require the notification
  }

  const listed = await mcpRpc<{ tools?: Array<Partial<McpToolInfo>> }>(
    url,
    "tools/list",
    {},
    cleanToken,
  );
  const tools: McpToolInfo[] = (listed.tools ?? [])
    .filter((t): t is McpToolInfo => Boolean(t.name))
    .slice(0, MAX_ACTIVE_MCP_TOOLS)
    .map((t) => ({
      name: t.name,
      description: t.description ?? "MCP external tool",
      inputSchema: t.inputSchema ?? { type: "object", properties: {} },
    }));

  return {
    url,
    serverName: init.serverInfo?.name ?? "MCP Server",
    tools,
    authToken: cleanToken,
  };
}

export function mcpToolsToOpenAI(tools: McpToolInfo[]): OpenAIToolDef[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: `mcp__${t.name}`,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

export async function callMcpTool(
  url: string,
  prefixedName: string,
  rawArgs: string,
  authToken?: string,
): Promise<string> {
  const realName = prefixedName.startsWith("mcp__") ? prefixedName.slice(5) : prefixedName;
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
    }>(url, "tools/call", { name: realName, arguments: args }, authToken);
    const text = (result.content ?? [])
      .map((c) => c.text ?? "")
      .filter(Boolean)
      .join("\n");
    return text || JSON.stringify(result);
  } catch (err) {
    return `MCP tool ${realName} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
