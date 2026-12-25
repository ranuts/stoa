import * as fs from "fs/promises";
import process, { type ChildProcess, spawn } from "process";
import { isDesktopPlatform } from "./platform";

export const DEFAULT_GATEWAY_PORT = 11435;
export const DEFAULT_GATEWAY_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`;
export const DEFAULT_MCP_SERVER_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/mcp`;

let gatewayChild: ChildProcess | null = null;

/**
 * Self-contained Node.js HTTP proxy script materialized into `process.dataDir`
 * at launch time so packaged Stoa.app / Stoa.exe works anywhere without needing
 * the source repository on disk.
 */
export const EMBEDDED_GATEWAY_SCRIPT = `import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";

const PORT = Number(process.env.STOA_GATEWAY_PORT || 11435);
const HOST = "127.0.0.1";
const DATA_DIR = process.env.STOA_DATA_DIR || "";
const trimSlash = (s) => { let r = s; while (r.endsWith("/")) r = r.slice(0, -1); return r; };
const LOCAL_UPSTREAM = trimSlash(process.env.STOA_LOCAL_UPSTREAM || "http://127.0.0.1:8080");
const CLOUD_UPSTREAM = trimSlash(process.env.STOA_CLOUD_UPSTREAM || "");
const CLOUD_KEY = process.env.STOA_CLOUD_KEY || "";
const CLOUD_MODEL = process.env.STOA_CLOUD_MODEL || "gpt-4o-mini";

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleRequest(req, res) {
  const url = req.url || "/";
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-stoa-route");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      status: "ok",
      gateway: "stoa",
      port: PORT,
      localUpstream: LOCAL_UPSTREAM,
      cloudConfigured: Boolean(CLOUD_UPSTREAM && CLOUD_KEY),
    }));
    return;
  }

  if (url === "/v1/models" && req.method === "GET") {
    const models = [
      { id: "stoa-local", object: "model", owned_by: "stoa-local" },
      ...(CLOUD_UPSTREAM && CLOUD_KEY ? [{ id: "stoa-cloud", object: "model", owned_by: "stoa-cloud" }] : []),
    ];
    try {
      const upstream = await fetch(\`\${LOCAL_UPSTREAM}/v1/models\`);
      if (upstream.ok) {
        const data = await upstream.json();
        if (Array.isArray(data?.data)) {
          for (const m of data.data) {
            if (m?.id && !models.some((x) => x.id === m.id)) models.push(m);
          }
        }
      }
    } catch {}
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: models }));
    return;
  }

  if (url.startsWith("/v1/chat/completions") && req.method === "POST") {
    const rawBody = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }

    const forceCloud =
      req.headers["x-stoa-route"] === "cloud" ||
      parsed.model === "stoa-cloud" ||
      parsed.model === "cloud";

    const useCloud = forceCloud && Boolean(CLOUD_UPSTREAM && CLOUD_KEY);
    const cloudEndpoint = CLOUD_UPSTREAM.endsWith("/chat/completions")
      ? CLOUD_UPSTREAM
      : CLOUD_UPSTREAM.endsWith("/v1")
        ? \`\${CLOUD_UPSTREAM}/chat/completions\`
        : \`\${CLOUD_UPSTREAM}/v1/chat/completions\`;
    const targetUrl = useCloud
      ? cloudEndpoint
      : \`\${LOCAL_UPSTREAM}/v1/chat/completions\`;

    if (useCloud && (parsed.model === "stoa-cloud" || parsed.model === "cloud")) {
      parsed.model = CLOUD_MODEL;
    }

    const headers = { "Content-Type": "application/json" };
    if (useCloud) headers.Authorization = \`Bearer \${CLOUD_KEY}\`;
    else if (req.headers.authorization) headers.Authorization = String(req.headers.authorization);

    try {
      const upstream = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(parsed),
      });
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") || "application/json",
        "X-Stoa-Route": useCloud ? "cloud" : "local",
      });
      if (!upstream.body) { res.end(); return; }
      const reader = upstream.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: \`Stoa gateway upstream error: \${err?.message || err}\` } }));
    }
    return;
  }

  if (url === "/mcp" && req.method === "POST") {
    const rawBody = await readBody(req);
    let rpc = {};
    try {
      rpc = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }));
      return;
    }
    const id = rpc.id ?? null;
    const method = rpc.method || "";
    const reply = (result) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    };

    if (method === "initialize") {
      reply({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "stoa-memory-mcp", version: "0.1.3" },
      });
      return;
    }
    if (method === "notifications/initialized") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === "tools/list") {
      reply({
        tools: [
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
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
            },
          },
        ],
      });
      return;
    }
    if (method === "tools/call") {
      const name = rpc.params?.name || "";
      const args = rpc.params?.arguments || {};
      const idxPath = DATA_DIR ? path.join(DATA_DIR, "index.json") : "";
      if (!idxPath) {
        reply({ content: [{ type: "text", text: "Stoa data directory not configured." }] });
        return;
      }
      try {
        const rawIdx = await fs.readFile(idxPath, "utf8");
        const parsedIdx = JSON.parse(rawIdx);
        if (name === "stoa_list_memories") {
          const q = String(args.query || "").trim().toLowerCase();
          const mems = Array.isArray(parsedIdx?.settings?.memories) ? parsedIdx.settings.memories : [];
          const matched = mems
            .filter((m) => m.enabled && (!q || String(m.content || "").toLowerCase().includes(q)))
            .map((m) => \`- [\${m.scope || "global"}] \${m.content}\`);
          reply({ content: [{ type: "text", text: matched.join("\\n") || "(no matching memories)" }] });
          return;
        }
        if (name === "stoa_add_memory") {
          const content = String(args.content || "").trim();
          if (!content) {
            reply({ content: [{ type: "text", text: "Error: content is required" }] });
            return;
          }
          parsedIdx.settings = parsedIdx.settings || {};
          parsedIdx.settings.memories = Array.isArray(parsedIdx.settings.memories)
            ? parsedIdx.settings.memories
            : [];
          parsedIdx.settings.memories.unshift({
            id: \`mem-\${Date.now().toString(36)}\`,
            content,
            enabled: true,
            createdAt: Date.now(),
            scope: String(args.scope || "global"),
          });
          await fs.writeFile(idxPath, JSON.stringify(parsedIdx, null, 2));
          reply({ content: [{ type: "text", text: \`Saved memory: \${content}\` }] });
          return;
        }
        if (name === "stoa_search_threads") {
          const q = String(args.query || "").trim().toLowerCase();
          const threads = Array.isArray(parsedIdx?.threads) ? parsedIdx.threads : [];
          const hits = threads
            .filter((t) => String(t.title || "").toLowerCase().includes(q))
            .slice(0, 10)
            .map((t) => \`- \${t.title} (\${t.id})\`);
          reply({ content: [{ type: "text", text: hits.join("\\n") || "(no matching threads)" }] });
          return;
        }
      } catch (e) {
        reply({ content: [{ type: "text", text: \`Error: \${e?.message || e}\` }] });
        return;
      }
      reply({ content: [{ type: "text", text: \`Unknown Stoa MCP tool: \${name}\` }] });
      return;
    }
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: \`Method not found: \${method}\` } }));
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: \`Unknown route: \${url}\` } }));
}

http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: String(err) } }));
  });
}).listen(PORT, HOST);
`;

export function isGatewayRunning(): boolean {
  return gatewayChild !== null;
}

export function stopLocalGateway(): void {
  if (gatewayChild) {
    try {
      gatewayChild.kill();
    } catch {
      // ignore
    }
    gatewayChild = null;
  }
}

export interface GatewayOptions {
  port?: number;
  localUpstream: string;
  cloudUpstream?: string;
  cloudApiKey?: string;
  cloudModel?: string;
  onExit?: () => void;
}

async function resolveNodeBinary(): Promise<string> {
  const candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  for (const c of candidates) {
    if (await fs.exists(c).catch(() => false)) return c;
  }
  return "node";
}

async function materializeGatewayScript(): Promise<string> {
  const dir = process.dataDir ?? process.env.TMPDIR ?? "/tmp";
  await fs.mkdir(dir, { recursive: true }).catch(() => undefined);
  const scriptPath = `${dir}/stoa-gateway.mjs`;
  await fs.writeFile(scriptPath, EMBEDDED_GATEWAY_SCRIPT);
  return scriptPath;
}

/**
 * Starts the local OpenAI-compatible AI Gateway (default :11435) so Cursor,
 * VS Code, Zed, or Claude Code can share Stoa's local/cloud routing.
 */
export async function startLocalGateway(opts: GatewayOptions): Promise<string> {
  if (!isDesktopPlatform()) {
    throw new Error("Local AI Gateway is only available on desktop.");
  }
  stopLocalGateway();

  const port = opts.port ?? DEFAULT_GATEWAY_PORT;
  const scriptPath = await materializeGatewayScript();
  const nodeBin = await resolveNodeBinary();

  const child = spawn(
    "/usr/bin/env",
    [
      `STOA_GATEWAY_PORT=${port}`,
      `STOA_DATA_DIR=${process.dataDir ?? ""}`,
      `STOA_LOCAL_UPSTREAM=${opts.localUpstream}`,
      `STOA_CLOUD_UPSTREAM=${opts.cloudUpstream ?? ""}`,
      `STOA_CLOUD_KEY=${opts.cloudApiKey ?? ""}`,
      `STOA_CLOUD_MODEL=${opts.cloudModel ?? "gpt-4o-mini"}`,
      nodeBin,
      scriptPath,
    ],
    { lines: true },
  );
  gatewayChild = child;

  child.on("exit", () => {
    if (gatewayChild === child) gatewayChild = null;
    opts.onExit?.();
  });

  const healthUrl = `http://127.0.0.1:${port}/health`;
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch(healthUrl);
      if (res.ok) return `http://127.0.0.1:${port}/v1`;
    } catch {
      // wait for listen
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Stoa Gateway did not respond on :${port}`);
}
