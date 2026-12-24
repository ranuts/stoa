#!/usr/bin/env node
/**
 * Stoa Local OpenAI-Compatible AI Gateway (zero dependencies).
 *
 * Exposes http://127.0.0.1:11435/v1 so external tools (Cursor, VS Code, Zed,
 * Continue, Claude Code) share Stoa's active local llama-server / MLX backend
 * or optional Cloud fallback through one stable endpoint.
 */
import http from "node:http";

const PORT = Number(process.env.STOA_GATEWAY_PORT || 11435);
const HOST = "127.0.0.1";
const LOCAL_UPSTREAM = (process.env.STOA_LOCAL_UPSTREAM || "http://127.0.0.1:8080").replace(/\/+$/, "");
const CLOUD_UPSTREAM = (process.env.STOA_CLOUD_UPSTREAM || "").replace(/\/+$/, "");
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
    res.end(
      JSON.stringify({
        status: "ok",
        gateway: "stoa",
        port: PORT,
        localUpstream: LOCAL_UPSTREAM,
        cloudConfigured: Boolean(CLOUD_UPSTREAM && CLOUD_KEY),
      }),
    );
    return;
  }

  if (url === "/v1/models" && req.method === "GET") {
    const models = [
      { id: "stoa-local", object: "model", owned_by: "stoa-local" },
      ...(CLOUD_UPSTREAM && CLOUD_KEY
        ? [{ id: "stoa-cloud", object: "model", owned_by: "stoa-cloud" }]
        : []),
    ];
    try {
      const upstream = await fetch(`${LOCAL_UPSTREAM}/v1/models`);
      if (upstream.ok) {
        const data = await upstream.json();
        if (Array.isArray(data?.data)) {
          for (const m of data.data) {
            if (m?.id && !models.some((x) => x.id === m.id)) models.push(m);
          }
        }
      }
    } catch {
      // Local engine may be idle/unloaded; still return Stoa virtual routes
    }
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
    const targetUrl = useCloud
      ? `${CLOUD_UPSTREAM}/v1/chat/completions`
      : `${LOCAL_UPSTREAM}/v1/chat/completions`;

    if (useCloud && (parsed.model === "stoa-cloud" || parsed.model === "cloud")) {
      parsed.model = CLOUD_MODEL;
    }

    const headers = { "Content-Type": "application/json" };
    if (useCloud) {
      headers.Authorization = `Bearer ${CLOUD_KEY}`;
    } else if (req.headers.authorization) {
      headers.Authorization = String(req.headers.authorization);
    }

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
      if (!upstream.body) {
        res.end();
        return;
      }
      const reader = upstream.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: `Stoa gateway could not reach ${useCloud ? "cloud" : "local"} upstream: ${
              err instanceof Error ? err.message : String(err)
            }`,
          },
        }),
      );
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: `Unknown route: ${url}` } }));
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: String(err) } }));
  });
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Stoa Gateway listening on http://${HOST}:${PORT}/v1 -> ${LOCAL_UPSTREAM}\n`);
});
