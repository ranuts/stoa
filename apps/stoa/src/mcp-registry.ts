import * as fs from "fs/promises";
import process, { type ChildProcess } from "process";
import { atomicWriteText } from "./attachment-files";
import type { OpenAIToolDef } from "./harness";
import { registerMcpToolAnnotations } from "./harness/tools/registry";
import {
  callMcpHttpTool,
  cancelledNotice,
  createMcpHttpClient,
  MAY_HAVE_RUN,
  MCP_CLIENT_INFO,
  TOOL_CALL_TIMEOUT_MS,
  McpClosedError,
  mcpResultText,
  type McpHttpClient,
  type McpTokenSource,
  type McpToolInfo,
  type McpToolResult,
  openMcpServer,
  pickMcpTools,
} from "./mcp";
import { spawnMcpServer } from "./mcp-stdio";

export type McpTransport = "http" | "stdio";

export interface McpRegistryEntry {
  id: string;
  name: string;
  transport: McpTransport;
  url?: string;
  /** Typed in the app; kept in the system's secret store, never in mcp.json. */
  authToken?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  enabled: boolean;
  disabledTools?: string[];
}

export interface McpRegistryFile {
  mcpServers: Record<
    string,
    {
      transport?: McpTransport;
      url?: string;
      headers?: Record<string, string>;
      command?: string;
      args?: string[];
      env?: Record<string, string>;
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
  tools: McpToolInfo[];
  /** Tools the server offers beyond the number Stoa uses. */
  leftOutTools: number;
  status: "connected" | "error";
  error?: string;
}

interface ActiveStdioClient {
  child: ChildProcess;
  nextId: number;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
}

/** `npx` and `uvx` download a server before its first start. */
const FIRST_START_TIMEOUT_MS = 60_000;

const activeStdioClients = new Map<string, ActiveStdioClient>();
/** The newest start of each program; one that was closed meanwhile is not in it. */
const openingStdio = new Map<string, object>();
/** Programs that ended by themselves, each with what starts it again. */
const endedStdio = new Map<string, () => Promise<McpRegistryConnection>>();
/** Calls that find the same program ended wait for one new start. */
const restartingStdio = new Map<string, Promise<McpRegistryConnection>>();
const activeHttpClients = new Map<string, McpHttpClient>();

/** Text values of a hand-written `env` or `headers` object. */
function readTextMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const pairs = Object.entries(raw)
    .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value))
    .map(([key, value]) => [key, String(value)] as const);
  return pairs.length > 0 ? Object.fromEntries(pairs) : undefined;
}

/** FNV-1a, 32 bits, in at most 7 characters. */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * The id of the service with this name. It becomes a part of tool names, so it holds only
 * `a-z0-9_-`, no `__`, and at most 24 characters; a name that does not fit gets a hash,
 * which keeps "a b" and "a_b", or two Chinese names, apart.
 */
export function mcpServerId(name: string): string {
  const clean = (text: string) => text.replace(/[^a-z0-9-]+/g, "_").replace(/^_+|_+$/g, "");
  const plain = clean(name.toLowerCase());
  if (plain === name && plain.length > 0 && plain.length <= 24) return plain;
  return `${clean(plain.slice(0, 16)) || "server"}_${shortHash(name)}`;
}

export function mcpRegistryFilePath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/mcp.json`;
}

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The services in the file, or null when it holds something else. */
function readMcpRegistryJson(raw: string): McpRegistryEntry[] | null {
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as Partial<McpRegistryFile>;
    if (!isObject(parsed)) return null;
    const servers = parsed.mcpServers;
    if (!isObject(servers)) return Object.keys(parsed).length === 0 ? [] : null;
    const out: McpRegistryEntry[] = [];
    for (const [key, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== "object") continue;
      const transport: McpTransport =
        cfg.transport === "stdio" || (!cfg.url && Boolean(cfg.command)) ? "stdio" : "http";
      out.push({
        id: mcpServerId(key),
        name: key,
        transport,
        url: cfg.url?.trim() || undefined,
        headers: readTextMap(cfg.headers),
        command: cfg.command?.trim() || undefined,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
        env: readTextMap(cfg.env),
        enabled: cfg.enabled !== false,
        disabledTools: Array.isArray(cfg.disabledTools) ? cfg.disabledTools.map(String) : undefined,
      });
    }
    return out;
  } catch {
    return null;
  }
}

export const parseMcpRegistryJson = (raw: string): McpRegistryEntry[] => readMcpRegistryJson(raw) ?? [];

export function serializeMcpRegistryJson(entries: McpRegistryEntry[]): string {
  const mcpServers: McpRegistryFile["mcpServers"] = {};
  for (const e of entries) {
    mcpServers[e.name || e.id] = {
      transport: e.transport,
      ...(e.url ? { url: e.url } : {}),
      ...(e.headers ? { headers: e.headers } : {}),
      ...(e.command ? { command: e.command } : {}),
      ...(e.args && e.args.length > 0 ? { args: e.args } : {}),
      ...(e.env ? { env: e.env } : {}),
      enabled: e.enabled,
      ...(e.disabledTools && e.disabledTools.length > 0
        ? { disabledTools: e.disabledTools }
        : {}),
    };
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

/** Keeps a file that cannot be read as `mcp.json.bak`, or under the next free number, and returns where. */
async function keepUnreadable(path: string, raw: string): Promise<string> {
  for (let n = 1; ; n++) {
    const copy = `${path}.bak${n === 1 ? "" : n}`;
    if (!(await fs.exists(copy))) {
      await atomicWriteText(copy, raw, true);
      return copy;
    }
    if ((await fs.readFile(copy, "utf8").catch(() => null)) === raw) return copy;
  }
}

/** Whether the file may hold services that the app does not have, also after it was repaired by hand. */
let isListUnread = false;

/** `unreadable` is where the text is kept when the file does not hold a list of services. */
export async function loadMcpRegistryEntries(): Promise<{ entries: McpRegistryEntry[]; unreadable?: string }> {
  const path = mcpRegistryFilePath();
  isListUnread = false;
  if (!path || !(await fs.exists(path).catch(() => false))) return { entries: [] };
  try {
    const raw = await fs.readFile(path, "utf8");
    const entries = readMcpRegistryJson(raw);
    isListUnread = entries === null;
    return entries ? { entries } : { entries: [], unreadable: await keepUnreadable(path, raw) };
  } catch {
    isListUnread = true;
    return { entries: [], unreadable: path };
  }
}

let lastSave: Promise<void> = Promise.resolve();

/** Rejects when the list could not be saved. What was asked for last is also written last. */
export function saveMcpRegistryEntries(entries: McpRegistryEntry[]): Promise<void> {
  const saving = lastSave.then(() => writeMcpRegistry(entries));
  lastSave = saving.catch(() => undefined);
  return saving;
}

async function writeMcpRegistry(entries: McpRegistryEntry[]): Promise<void> {
  const path = mcpRegistryFilePath();
  if (!path || !process.dataDir) return;
  await fs.mkdir(process.dataDir, { recursive: true });
  if (await fs.exists(path)) {
    const raw = await fs.readFile(path, "utf8");
    if (raw.trim() && (isListUnread || !readMcpRegistryJson(raw))) await keepUnreadable(path, raw);
  }
  await atomicWriteText(path, serializeMcpRegistryJson(entries), true);
  isListUnread = false;
}

/** `limit` is a time in milliseconds, or a signal that ends the request when it aborts. */
function sendStdioRpc<T>(
  client: ActiveStdioClient,
  method: string,
  params?: Record<string, unknown>,
  limit: number | AbortSignal = 15000,
): Promise<T> {
  const caller = typeof limit === "number" ? undefined : limit;
  if (caller?.aborted) return Promise.reject(new Error("Stopped before it was sent"));
  const id = client.nextId++;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    ...(params ? { params } : {}),
  });
  return new Promise<T>((resolve, reject) => {
    const timer =
      typeof limit === "number"
        ? setTimeout(() => {
            client.pending.delete(id);
            reject(new Error(`Stdio MCP "${method}" timed out`));
          }, limit)
        : undefined;
    const onCancel = () => {
      client.pending.delete(id);
      reject(new Error(`Stdio MCP "${method}" was given up`));
      try {
        client.child.write(`${cancelledNotice(id)}\n`);
      } catch {
        // The program has just ended
      }
    };
    const settle = () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onCancel);
    };
    caller?.addEventListener("abort", onCancel, { once: true });
    client.pending.set(id, {
      resolve: (val) => {
        settle();
        resolve(val as T);
      },
      reject: (err) => {
        settle();
        reject(err);
      },
    });
    try {
      client.child.write(`${payload}\n`);
    } catch (err) {
      settle();
      client.pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/** Also ends a connection that is still being opened. */
export function disconnectRegistryServer(serverId: string): void {
  activeHttpClients.get(serverId)?.token.close?.();
  activeHttpClients.delete(serverId);
  openingStdio.delete(serverId);
  endedStdio.delete(serverId);
  restartingStdio.delete(serverId);
  const client = activeStdioClients.get(serverId);
  if (!client) return;
  activeStdioClients.delete(serverId);
  for (const [, p] of client.pending) {
    p.reject(new McpClosedError());
  }
  client.pending.clear();
  try {
    client.child.kill();
  } catch {
    // ignore
  }
}

export function disconnectAllRegistryStdio(): void {
  // Has those that run, are starting, or have ended by themselves
  for (const id of Array.from(openingStdio.keys())) {
    disconnectRegistryServer(id);
  }
}

/** 127 is how a shell says that there is no such program. */
export function describeMcpExit(command: string, code: number | null | undefined, lastError: string): string {
  if (code === 127) return `${command} was not found on this computer`;
  return `${command} stopped (${lastError.slice(0, 200) || `exit code ${code ?? "unknown"}`})`;
}

async function connectGenericStdioMcp(
  entry: McpRegistryEntry,
  start: typeof spawnMcpServer,
): Promise<McpRegistryConnection> {
  if (!entry.command) throw new Error("Stdio MCP command is required");
  disconnectRegistryServer(entry.id);

  const opening = {};
  openingStdio.set(entry.id, opening);
  const child = await start(entry.command, entry.args ?? [], entry.env);
  if (openingStdio.get(entry.id) !== opening) {
    child.kill();
    throw new McpClosedError();
  }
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

  let lastError = "";
  child.on("stderr", (line) => {
    if (line.trim()) lastError = line.trim();
  });

  child.on("exit", (res) => {
    if (activeStdioClients.get(entry.id) === client) {
      activeStdioClients.delete(entry.id);
      endedStdio.set(entry.id, () => connectMcpRegistryEntry(entry, undefined, start));
    }
    for (const [, p] of client.pending) {
      p.reject(new Error(describeMcpExit(entry.command ?? "", res.code, lastError)));
    }
    client.pending.clear();
  });

  const init = await sendStdioRpc<{ serverInfo?: { name?: string } }>(client, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: MCP_CLIENT_INFO,
  }, FIRST_START_TIMEOUT_MS);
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
  return {
    id: entry.id,
    name: init.serverInfo?.name || entry.name,
    transport: "stdio",
    ...pickMcpTools(listed.tools ?? [], entry.disabledTools),
    status: "connected",
  };
}

export async function connectMcpRegistryEntry(
  entry: McpRegistryEntry,
  token: McpTokenSource = async () => entry.authToken,
  start = spawnMcpServer,
): Promise<McpRegistryConnection> {
  try {
    if (entry.transport === "stdio") {
      return await connectGenericStdioMcp(entry, start);
    }
    if (!entry.url) throw new Error("HTTP MCP URL is required");
    disconnectRegistryServer(entry.id);
    const client = createMcpHttpClient(entry.url, token, entry.headers);
    activeHttpClients.set(entry.id, client);
    const { serverName, ...opened } = await openMcpServer(client, entry.disabledTools).finally(() => {
      if (activeHttpClients.get(entry.id) !== client) throw new McpClosedError();
    });
    return {
      id: entry.id,
      name: entry.name || serverName,
      transport: "http",
      url: entry.url,
      ...opened,
      status: "connected",
    };
  } catch (err) {
    // A server that failed its handshake may still be running; a closed one may have a successor
    if (!(err instanceof McpClosedError)) disconnectRegistryServer(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      transport: entry.transport,
      url: entry.url,
      tools: [],
      leftOutTools: 0,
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
    for (const t of conn.tools) {
      if (disabled.has(t.name)) continue;
      const prefixed = `mcp_${conn.id}__${t.name}`;
      registerMcpToolAnnotations(prefixed, t.annotations);
      out.push({
        type: "function",
        function: {
          name: prefixed,
          description: `[${conn.name}] ${t.description}`,
          parameters: t.inputSchema,
        },
      });
    }
  }
  return out;
}

/** Starts a program that has ended once more, for all calls that need it. */
function restartStdio(id: string, connect: () => Promise<McpRegistryConnection>): Promise<McpRegistryConnection> {
  const running = restartingStdio.get(id);
  if (running) return running;
  const restarting = connect();
  restartingStdio.set(id, restarting);
  void restarting.then(() => {
    if (restartingStdio.get(id) === restarting) restartingStdio.delete(id);
  });
  return restarting;
}

/**
 * Waits until the server answers or `signal` aborts. `onRestart` gets the new connection of a
 * program that had ended, which may be a failed one.
 */
export async function callRegistryMcpTool(
  connections: McpRegistryConnection[],
  prefixedName: string,
  rawArgs: string,
  signal: AbortSignal = AbortSignal.timeout(TOOL_CALL_TIMEOUT_MS),
  onRestart?: (before: McpRegistryConnection, now: McpRegistryConnection) => void,
): Promise<string | null> {
  if (!prefixedName.startsWith("mcp_")) return null;
  const sepIdx = prefixedName.indexOf("__");
  if (sepIdx <= 4) return null;
  const serverId = prefixedName.slice(4, sepIdx);
  const realToolName = prefixedName.slice(sepIdx + 2);
  const conn = connections.find((c) => c.id === serverId);
  if (!conn) return null;
  if (conn.status !== "connected") return `Error: MCP server "${conn.name}" is not connected: ${conn.error}`;

  const httpClient = activeHttpClients.get(conn.id);
  if (httpClient) return callMcpHttpTool(httpClient, realToolName, rawArgs, signal);

  const ended = endedStdio.get(conn.id);
  const restarting = ended ? restartStdio(conn.id, ended) : restartingStdio.get(conn.id);
  if (restarting) {
    const now = await restarting;
    onRestart?.(conn, now);
    if (now.status === "error") {
      return `Error: MCP server "${conn.name}" had stopped and could not be started again: ${now.error}`;
    }
  }
  const stdioClient = activeStdioClients.get(conn.id);
  if (!stdioClient) {
    return `Error: MCP server "${conn.name}" is disconnected.`;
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
    const params = { name: realToolName, arguments: args };
    const result = await sendStdioRpc<McpToolResult>(stdioClient, "tools/call", params, signal);
    return mcpResultText(realToolName, result);
  } catch (err) {
    const isUnclear = signal.aborted || activeStdioClients.get(conn.id) !== stdioClient;
    const reason = err instanceof Error ? err.message : String(err);
    return `Error: MCP tool ${realToolName} failed: ${reason}${isUnclear ? `. ${MAY_HAVE_RUN}` : ""}`;
  }
}
