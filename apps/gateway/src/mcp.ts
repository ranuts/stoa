import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { MemoryItem } from "@stoa/core/types";

declare const __STOA_APP_VERSION__: string;
import { tellHost } from "./host.ts";
import { DATA_DIR } from "./settings.ts";
import { errorText, readJsonObject, sendJson } from "./util.ts";

const TOOLS = [
  {
    name: "stoa_list_memories",
    description: "List durable user preferences and project memories stored in Stoa.",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  },
  {
    name: "stoa_add_memory",
    description: "Save a durable preference or project fact into Stoa long-term memory.",
    inputSchema: {
      type: "object",
      properties: { content: { type: "string" }, scope: { type: "string" } },
      required: ["content"],
    },
  },
  {
    name: "stoa_search_threads",
    description: "Search recent local Stoa conversation threads by keyword.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
];

/** The parts of the app's index.json used here; everything else in it is written back untouched. */
interface AppIndex {
  settings?: { memories?: MemoryItem[] };
  threads?: Array<{ id: string; title?: string }>;
}

type ToolArgs = Record<string, unknown>;
const queryOf = (args: ToolArgs) => String(args.query || "").trim().toLowerCase();

/**
 * In-memory read-your-own-writes buffer for memories delegated to the desktop host
 * (single writer for index.json) so immediate `stoa_list_memories` calls see them
 * even before the host's debounced disk flush completes.
 */
const MAX_PENDING_MEMORIES = 50;
const pendingMemories: MemoryItem[] = [];

function listMemories(index: AppIndex, args: ToolArgs): string {
  const q = queryOf(args);
  const disk = index.settings?.memories ?? [];
  const diskIds = new Set(disk.map((m) => m.id));
  for (let i = pendingMemories.length - 1; i >= 0; i--) {
    if (diskIds.has(pendingMemories[i].id)) pendingMemories.splice(i, 1);
  }
  const merged = [...pendingMemories, ...disk];
  const lines = merged
    .filter((m) => m.enabled && (!q || m.content.toLowerCase().includes(q)))
    .map((m) => `- [${m.scope || "global"}] ${m.content}`);
  return lines.join("\n") || "(no matching memories)";
}

function searchThreads(index: AppIndex, args: ToolArgs): string {
  const q = queryOf(args);
  const lines = (index.threads ?? [])
    .filter((t) => String(t.title || "").toLowerCase().includes(q))
    .slice(0, 10)
    .map((t) => `- ${t.title} (${t.id})`);
  return lines.join("\n") || "(no matching threads)";
}

function addMemory(args: ToolArgs): { text: string; isError?: boolean } {
  const content = String(args.content || "").trim().slice(0, 500);
  if (!content) return { text: "Error: content is required", isError: true };
  const createdAt = Date.now();
  const id = `mem-${createdAt.toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const scope = String(args.scope || "global").slice(0, 128);
  pendingMemories.unshift({ id, content, enabled: true, scope, createdAt });
  if (pendingMemories.length > MAX_PENDING_MEMORIES) {
    pendingMemories.length = MAX_PENDING_MEMORIES;
  }
  // Delegate persistence to the desktop app (single writer for index.json) to prevent dual-writer clobbering
  tellHost({ __stoa_remote: "add_memory", id, content, scope, createdAt });
  return { text: `Saved memory: ${content}` };
}

async function callTool(name: string, args: ToolArgs): Promise<{ text: string; isError?: boolean }> {
  if (name === "stoa_add_memory") return addMemory(args);
  if (!DATA_DIR) return { text: "Stoa data directory not configured.", isError: true };
  const indexPath = path.join(DATA_DIR, "index.json");
  try {
    const index = JSON.parse(await fs.readFile(indexPath, "utf8")) as AppIndex;
    if (name === "stoa_list_memories") return { text: listMemories(index, args) };
    if (name === "stoa_search_threads") return { text: searchThreads(index, args) };
    return { text: `Unknown Stoa MCP tool: ${name}`, isError: true };
  } catch (err) {
    return { text: `Error: ${errorText(err)}`, isError: true };
  }
}

interface RpcRequest {
  id: string | number | null;
  method: string;
  params: { name?: string; arguments?: unknown };
}

/** /mcp: Stoa's memories and threads for other AI apps on this computer. */
export async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const rpc = await readJsonObject<RpcRequest>(req);
  if (!rpc) {
    sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } });
    return;
  }
  const id = rpc.id ?? null;
  const reply = (result: object) => sendJson(res, 200, { jsonrpc: "2.0", id, result });
  if (rpc.method === "initialize") {
    reply({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "stoa-memory-mcp", version: __STOA_APP_VERSION__ },
    });
  } else if (rpc.method === "ping") {
    reply({});
  } else if (typeof rpc.method === "string" && rpc.method.startsWith("notifications/")) {
    res.writeHead(204);
    res.end();
  } else if (rpc.method === "tools/list") reply({ tools: TOOLS });
  else if (rpc.method === "tools/call") {
    const rawArgs = rpc.params?.arguments;
    const args: ToolArgs =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as ToolArgs)
        : {};
    const outcome = await callTool(String(rpc.params?.name ?? ""), args);
    reply({
      content: [{ type: "text", text: outcome.text }],
      ...(outcome.isError ? { isError: true } : {}),
    });
  } else {
    const message = `Method not found: ${rpc.method ?? ""}`;
    sendJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message } });
  }
}
