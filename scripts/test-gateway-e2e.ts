#!/usr/bin/env bun
/**
 * Real localhost end-to-end integration test for Stoa's embedded Local AI Gateway.
 * Spawns the actual `EMBEDDED_GATEWAY_SCRIPT` on an ephemeral localhost port against
 * a mock OpenAI upstream server and verifies:
 *  - 401 when Authorization / x-api-key is missing
 *  - 403 when cross-origin browser `Origin` header is sent
 *  - 200 on `/v1/models` with valid Bearer token
 *  - 200 on `/v1/messages` Anthropic Messages API translation round-trip
 *  - Clean shutdown on stdin EOF (zero orphan processes)
 */
import { readFileSync } from "fs";
import { resolve } from "path";

function loadEmbeddedGatewayScript(): string {
  const src = readFileSync(resolve(import.meta.dir, "../src/gateway.ts"), "utf8");
  const marker = "export const EMBEDDED_GATEWAY_SCRIPT = String.raw`";
  const markerAlt = "export const EMBEDDED_GATEWAY_SCRIPT = `";
  const isRaw = src.includes(marker);
  const startMarker = isRaw ? marker : markerAlt;
  const startIdx = src.indexOf(startMarker);
  if (startIdx < 0) throw new Error("Could not locate EMBEDDED_GATEWAY_SCRIPT in src/gateway.ts");
  const bodyStart = startIdx + startMarker.length;
  // Use JS's own template-literal unescaping by evaluating ONLY the string literal in isolation
  const endIdx = src.indexOf("\n`;", bodyStart);
  if (endIdx < 0) throw new Error("Could not locate end of EMBEDDED_GATEWAY_SCRIPT");
  const literal = src.slice(bodyStart, endIdx + 1);
  if (isRaw) return literal;
  // Parse the exact JS template literal escapes sequentially so \\n stays \n in regexes/strings
  let out = "";
  for (let i = 0; i < literal.length; i++) {
    if (literal[i] === "\\" && i + 1 < literal.length) {
      const next = literal[i + 1];
      if (next === "\\" || next === "`" || next === "$") {
        out += next;
        i++;
        continue;
      }
      if (next === "n") {
        out += "\n";
        i++;
        continue;
      }
      if (next === "r") {
        out += "\r";
        i++;
        continue;
      }
      if (next === "t") {
        out += "\t";
        i++;
        continue;
      }
    }
    out += literal[i];
  }
  return out;
}

const EMBEDDED_GATEWAY_SCRIPT = loadEmbeddedGatewayScript();

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`✗ E2E assertion failed: ${msg}`);
    process.exit(1);
  }
}

const mockServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/chat/completions") {
      const body = (await req.json()) as { model?: string };
      return Response.json({
        id: "chatcmpl-mock",
        object: "chat.completion",
        model: body.model || "mock-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Hello from mock upstream" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      });
    }
    return Response.json({ data: [{ id: "mock-model" }] });
  },
});

const gwPort = 18000 + Math.floor(Math.random() * 9000);
const token = "stoa-e2e-secret-token-123456";

const gwProc = Bun.spawn(["node", "--input-type=module", "-e", EMBEDDED_GATEWAY_SCRIPT], {
  stdin: "pipe",
  stdout: "pipe",
  stderr: "pipe",
});

try {
  gwProc.stdin.write(
    `${JSON.stringify({
      port: gwPort,
      dataDir: "",
      localUpstream: `http://127.0.0.1:${mockServer.port}`,
      cloudUpstream: "",
      cloudApiKey: "",
      cloudModel: "mock-model",
      authToken: token,
      allowLan: false,
      keepAwake: false,
      relayOrigin: "",
      relaySecret: "",
      relayRoomId: "",
    })}\n`,
  );

  // Wait for gateway ready JSON event on stdout
  const reader = gwProc.stdout.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + 5000;
  let ready = false;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    if (buf.includes("__stoa_host") || buf.includes("__stoa_lan")) {
      ready = true;
      break;
    }
  }
  reader.releaseLock();
  if (!ready) {
    const errText = await new Response(gwProc.stderr).text().catch(() => "");
    assert(false, `Gateway did not report ready within 5s (stdout=${buf}, stderr=${errText.slice(0, 400)})`);
  }

  const base = `http://127.0.0.1:${gwPort}`;

  // 1. Missing auth -> 401
  const unauth = await fetch(`${base}/v1/models`);
  assert(unauth.status === 401, `Expected 401 without auth, got ${unauth.status}`);

  // 2. Cross-origin browser Origin -> 403
  const badOrigin = await fetch(`${base}/v1/models`, {
    headers: { Authorization: `Bearer ${token}`, Origin: "https://evil.example" },
  });
  assert(badOrigin.status === 403, `Expected 403 for cross-origin Origin, got ${badOrigin.status}`);

  // 3. Valid Bearer token -> 200 /v1/models
  const okModels = await fetch(`${base}/v1/models`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert(okModels.status === 200, `Expected 200 on /v1/models, got ${okModels.status}`);
  const modelsJson = (await okModels.json()) as { data?: Array<{ id?: string }> };
  assert(Array.isArray(modelsJson.data), "Expected models.data array");

  // 4. Anthropic /v1/messages translation round-trip
  const anthRes = await fetch(`${base}/v1/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": token },
    body: JSON.stringify({
      model: "stoa-local",
      max_tokens: 64,
      messages: [{ role: "user", content: "Ping" }],
    }),
  });
  assert(anthRes.status === 200, `Expected 200 on /v1/messages, got ${anthRes.status}`);
  const anthJson = (await anthRes.json()) as {
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
  assert(anthJson.type === "message", `Expected Anthropic type=message, got ${anthJson.type}`);
  assert(
    anthJson.content?.[0]?.text === "Hello from mock upstream",
    `Unexpected Anthropic content: ${JSON.stringify(anthJson)}`,
  );

  // 5. Clean stdin EOF shutdown
  gwProc.stdin.end();
  const exitCode = await Promise.race([
    gwProc.exited,
    new Promise<number>((r) => setTimeout(() => r(-1), 3000)),
  ]);
  assert(exitCode === 0, `Expected clean exit 0 on stdin EOF, got ${exitCode}`);

  console.log("✓ Gateway E2E passed (401 auth, 403 Origin, /v1/models, /v1/messages, clean stdin-EOF exit)");
} finally {
  try {
    gwProc.kill();
  } catch {
    // ignore
  }
  mockServer.stop(true);
}
