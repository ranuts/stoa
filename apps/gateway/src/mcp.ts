import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { MemoryItem } from "../../stoa/src/types.ts";
import { tellHost } from "./host.ts";
import { DATA_DIR } from "./settings.ts";
import { errorText, readJsonObject, sendJson } from "./util.ts";

const MAX_MEMORIES = 200;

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

function listMemories(index: AppIndex, args: ToolArgs): string {
  const q = queryOf(args);
  const lines = (index.settings?.memories ?? [])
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

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.gw-${crypto.randomUUID()}`;
  try {
    await fs.writeFile(tmpPath, content, "utf8");
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function addMemory(indexPath: string, index: AppIndex, args: ToolArgs): Promise<string> {
  const content = String(args.content || "").trim().slice(0, 500);
  if (!content) return "Error: content is required";
  const createdAt = Date.now();
  const id = `mem-${createdAt.toString(36)}`;
  const scope = String(args.scope || "global").slice(0, 128);
  const added = { id, content, enabled: true, createdAt, scope };
  const memories = [added, ...(index.settings?.memories ?? [])].slice(0, MAX_MEMORIES);
  const updated = { ...index, settings: { ...index.settings, memories } };
  await atomicWriteFile(indexPath, JSON.stringify(updated, null, 2));
  // The app keeps its own copy, and its next save would otherwise lose this memory
  tellHost({ __stoa_remote: "add_memory", id, content, scope, createdAt });
  return `Saved memory: ${content}`;
}

async function callTool(name: string, args: ToolArgs): Promise<string> {
  if (!DATA_DIR) return "Stoa data directory not configured.";
  const indexPath = path.join(DATA_DIR, "index.json");
  try {
    const index = JSON.parse(await fs.readFile(indexPath, "utf8")) as AppIndex;
    if (name === "stoa_list_memories") return listMemories(index, args);
    if (name === "stoa_add_memory") return await addMemory(indexPath, index, args);
    if (name === "stoa_search_threads") return searchThreads(index, args);
    return `Unknown Stoa MCP tool: ${name}`;
  } catch (err) {
    return `Error: ${errorText(err)}`;
  }
}

interface RpcRequest {
  id: string | number | null;
  method: string;
  params: { name?: string; arguments?: ToolArgs };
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
      serverInfo: { name: "stoa-memory-mcp", version: "0.1.5" },
    });
  } else if (rpc.method === "notifications/initialized") {
    res.writeHead(204);
    res.end();
  } else if (rpc.method === "tools/list") reply({ tools: TOOLS });
  else if (rpc.method === "tools/call") {
    const text = await callTool(rpc.params?.name ?? "", rpc.params?.arguments ?? {});
    reply({ content: [{ type: "text", text }] });
  } else {
    const message = `Method not found: ${rpc.method ?? ""}`;
    sendJson(res, 400, { jsonrpc: "2.0", id, error: { code: -32601, message } });
  }
}
