import { compactToolOutput, type OpenAIToolDef } from "./harness";

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerConnection {
  url: string;
  serverName: string;
  tools: McpToolInfo[];
}

const MAX_ACTIVE_MCP_TOOLS = 4; // Combined with 4 built-in tools -> stays <= 8 total for 9B/12B reliability.
let rpcId = 1;

async function mcpRpc<T>(url: string, method: string, params?: Record<string, unknown>): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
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
  const json = (await res.json()) as {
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
export async function connectMcpServer(rawUrl: string): Promise<McpServerConnection> {
  const url = rawUrl.trim();
  if (!url) throw new Error("MCP URL is required");

  const init = await mcpRpc<{ serverInfo?: { name?: string } }>(url, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "stoa", version: "0.1.0" },
  });

  const listed = await mcpRpc<{ tools?: Array<Partial<McpToolInfo>> }>(url, "tools/list", {});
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
    }>(url, "tools/call", { name: realName, arguments: args });
    const text = (result.content ?? [])
      .map((c) => c.text ?? "")
      .filter(Boolean)
      .join("\n");
    return compactToolOutput(text || JSON.stringify(result));
  } catch (err) {
    return `MCP tool ${realName} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
