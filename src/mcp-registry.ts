import * as fs from "fs/promises";
import process, { type ChildProcess, spawn } from "process";
import { compactToolOutput, type OpenAIToolDef } from "./harness";
import { callMcpTool, connectMcpServer, MCP_CLIENT_INFO, type McpToolInfo } from "./mcp";

export type McpTransport = "http" | "stdio";

export interface McpRegistryEntry {
  id: string;
  name: string;
  transport: McpTransport;
  url?: string;
  authToken?: string;
  command?: string;
  args?: string[];
  enabled: boolean;
  disabledTools?: string[];
}

export interface McpRegistryFile {
  mcpServers: Record<
    string,
    {
      transport?: McpTransport;
      url?: string;
      command?: string;
      args?: string[];
      enabled?: boolean;
      disabledTools?: string[];
    }
  >;
}

export interface McpRegistryConnection {
  id: string;
  name: string;
  transport: McpTransport;
  url?: string;
  authToken?: string;
  tools: McpToolInfo[];
  status: "connected" | "error";
  error?: string;
}

interface ActiveStdioClient {
  child: ChildProcess;
  nextId: number;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
}

const activeStdioClients = new Map<string, ActiveStdioClient>();

function sanitizeServerId(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 24) || "server"
  );
}

export function mcpRegistryFilePath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/mcp.json`;
}

export function parseMcpRegistryJson(raw: string): McpRegistryEntry[] {
  try {
    const parsed = JSON.parse(raw) as Partial<McpRegistryFile>;
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== "object") return [];
    const out: McpRegistryEntry[] = [];
    for (const [key, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== "object") continue;
      const transport: McpTransport =
        cfg.transport === "stdio" || (!cfg.url && Boolean(cfg.command)) ? "stdio" : "http";
      out.push({
        id: sanitizeServerId(key),
        name: key,
        transport,
        url: cfg.url?.trim() || undefined,
        command: cfg.command?.trim() || undefined,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
        enabled: cfg.enabled !== false,
        disabledTools: Array.isArray(cfg.disabledTools) ? cfg.disabledTools.map(String) : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeMcpRegistryJson(entries: McpRegistryEntry[]): string {
  const mcpServers: McpRegistryFile["mcpServers"] = {};
  for (const e of entries) {
    mcpServers[e.name || e.id] = {
      transport: e.transport,
      ...(e.url ? { url: e.url } : {}),
      ...(e.command ? { command: e.command } : {}),
      ...(e.args && e.args.length > 0 ? { args: e.args } : {}),
      enabled: e.enabled,
      ...(e.disabledTools && e.disabledTools.length > 0
        ? { disabledTools: e.disabledTools }
        : {}),
    };
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

export async function loadMcpRegistryEntries(): Promise<McpRegistryEntry[]> {
  const path = mcpRegistryFilePath();
  if (!path) return [];
  try {
    if (!(await fs.exists(path))) return [];
    const raw = await fs.readFile(path, "utf8");
    return parseMcpRegistryJson(raw);
  } catch {
    return [];
  }
}

export async function saveMcpRegistryEntries(entries: McpRegistryEntry[]): Promise<void> {
  const path = mcpRegistryFilePath();
  if (!path || !process.dataDir) return;
  try {
    await fs.mkdir(process.dataDir, { recursive: true });
    await fs.writeFile(path, serializeMcpRegistryJson(entries));
  } catch {
    // ignore storage errors
  }
}

function sendStdioRpc<T>(
  client: ActiveStdioClient,
  method: string,
  params?: Record<string, unknown>,
  timeoutMs = 15000,
): Promise<T> {
  const id = client.nextId++;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    ...(params ? { params } : {}),
  });
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.pending.delete(id);
      reject(new Error(`Stdio MCP "${method}" timed out`));
    }, timeoutMs);
    client.pending.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val as T);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    try {
      client.child.write(`${payload}\n`);
    } catch (err) {
      clearTimeout(timer);
      client.pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function disconnectRegistryStdio(serverId: string): void {
  const client = activeStdioClients.get(serverId);
  if (!client) return;
  activeStdioClients.delete(serverId);
  for (const [, p] of client.pending) {
    p.reject(new Error("Stdio MCP disconnected"));
  }
  client.pending.clear();
  try {
    client.child.kill();
  } catch {
    // ignore
  }
}

export function disconnectAllRegistryStdio(): void {
  for (const id of Array.from(activeStdioClients.keys())) {
    disconnectRegistryStdio(id);
  }
}

async function connectGenericStdioMcp(entry: McpRegistryEntry): Promise<McpRegistryConnection> {
  if (!entry.command) throw new Error("Stdio MCP command is required");
  disconnectRegistryStdio(entry.id);

  const child = spawn(entry.command, entry.args ?? [], { lines: true });
  const client: ActiveStdioClient = {
    child,
    nextId: 1,
    pending: new Map(),
  };
  activeStdioClients.set(entry.id, client);

  child.on("stdout", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === "number") {
        const handler = client.pending.get(msg.id);
        if (handler) {
          client.pending.delete(msg.id);
          if (msg.error) handler.reject(new Error(msg.error.message ?? "MCP error"));
          else handler.resolve(msg.result);
        }
      }
    } catch {
      // ignore non-JSON stdout
    }
  });

  child.on("exit", () => {
    if (activeStdioClients.get(entry.id) === client) {
      activeStdioClients.delete(entry.id);
    }
    for (const [, p] of client.pending) {
      p.reject(new Error("Stdio MCP exited"));
    }
    client.pending.clear();
  });

  const init = await sendStdioRpc<{ serverInfo?: { name?: string } }>(client, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: MCP_CLIENT_INFO,
  });
  try {
    child.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  } catch {
    // ignore
  }
  const listed = await sendStdioRpc<{ tools?: Array<Partial<McpToolInfo>> }>(
    client,
    "tools/list",
    {},
  );
  const tools: McpToolInfo[] = (listed.tools ?? [])
    .filter((t): t is McpToolInfo => Boolean(t.name))
    .slice(0, 24)
    .map((t) => ({
      name: t.name,
      description: t.description ?? "Stdio MCP tool",
      inputSchema: t.inputSchema ?? { type: "object", properties: {} },
    }));

  return {
    id: entry.id,
    name: init.serverInfo?.name || entry.name,
    transport: "stdio",
    tools,
    status: "connected",
  };
}

export async function connectMcpRegistryEntry(
  entry: McpRegistryEntry,
): Promise<McpRegistryConnection> {
  try {
    if (entry.transport === "stdio") {
      return await connectGenericStdioMcp(entry);
    }
    if (!entry.url) throw new Error("HTTP MCP URL is required");
    const conn = await connectMcpServer(entry.url, entry.authToken);
    return {
      id: entry.id,
      name: entry.name || conn.serverName,
      transport: "http",
      url: conn.url,
      authToken: conn.authToken,
      tools: conn.tools,
      status: "connected",
    };
  } catch (err) {
    // A server that failed its handshake may still be running.
    if (entry.transport === "stdio") disconnectRegistryStdio(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      transport: entry.transport,
      url: entry.url,
      tools: [],
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function registryToolsToOpenAI(
  connections: McpRegistryConnection[],
  entries: McpRegistryEntry[],
): OpenAIToolDef[] {
  const entryMap = new Map(entries.map((e) => [e.id, e]));
  const out: OpenAIToolDef[] = [];
  for (const conn of connections) {
    if (conn.status !== "connected") continue;
    const entry = entryMap.get(conn.id);
    if (entry && !entry.enabled) continue;
    const disabled = new Set(entry?.disabledTools ?? []);
    const sid = sanitizeServerId(conn.id);
    for (const t of conn.tools) {
      if (disabled.has(t.name)) continue;
      out.push({
        type: "function",
        function: {
          name: `mcp_${sid}__${t.name}`,
          description: `[${conn.name}] ${t.description}`,
          parameters: t.inputSchema,
        },
      });
    }
  }
  return out;
}

export async function callRegistryMcpTool(
  connections: McpRegistryConnection[],
  prefixedName: string,
  rawArgs: string,
): Promise<string | null> {
  if (!prefixedName.startsWith("mcp_")) return null;
  const sepIdx = prefixedName.indexOf("__");
  if (sepIdx <= 4) return null;
  const serverId = prefixedName.slice(4, sepIdx);
  const realToolName = prefixedName.slice(sepIdx + 2);
  const conn = connections.find(
    (c) => sanitizeServerId(c.id) === serverId && c.status === "connected",
  );
  if (!conn) return null;

  if (conn.transport === "http" && conn.url) {
    return callMcpTool(conn.url, `mcp__${realToolName}`, rawArgs, conn.authToken);
  }

  const stdioClient = activeStdioClients.get(conn.id);
  if (!stdioClient) {
    return `MCP server "${conn.name}" is disconnected.`;
  }
  let args: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON args for MCP tool ${realToolName}`;
    }
  }
  try {
    const result = await sendStdioRpc<{
      content?: Array<{ type?: string; text?: string }>;
    }>(stdioClient, "tools/call", { name: realToolName, arguments: args });
    const text = (result.content ?? [])
      .map((c) => c.text ?? "")
      .filter(Boolean)
      .join("\n");
    return compactToolOutput(text || JSON.stringify(result));
  } catch (err) {
    return `MCP tool ${realToolName} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
