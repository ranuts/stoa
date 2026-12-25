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
import { EMBEDDED_GATEWAY_SCRIPT } from "../src/gateway-script.ts";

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
const companionToken = "stoa-e2e-companion-token-654321";
const pairPin = "482910";

const gwProc = Bun.spawn([process.execPath, "-e", EMBEDDED_GATEWAY_SCRIPT], {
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
      companionToken,
      pairPin,
      allowLan: true,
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
    if (buf.includes("__stoa_ready")) {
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

  // 5. 6-digit LAN PIN pairing (wrong PIN -> 401, valid PIN -> 200 + companionToken)
  const badPin = await fetch(`${base}/stoa/v1/pair-pin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Stoa-Client-Id": "mob-e2e-1" },
    body: JSON.stringify({ pin: "000000" }),
  });
  assert(badPin.status === 401, `Expected 401 on wrong PIN, got ${badPin.status}`);

  const goodPin = await fetch(`${base}/stoa/v1/pair-pin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Stoa-Client-Id": "mob-e2e-1" },
    body: JSON.stringify({ pin: pairPin }),
  });
  assert(goodPin.status === 200, `Expected 200 on valid PIN, got ${goodPin.status}`);
  const pinJson = (await goodPin.json()) as { ok?: boolean; token?: string; name?: string };
  assert(
    pinJson.ok === true && pinJson.token === companionToken && Boolean(pinJson.name),
    `Unexpected /pair-pin response: ${JSON.stringify(pinJson)}`,
  );

  // 6. Companion peer revocation -> 403, then re-pair via valid PIN un-revokes -> 200
  const okStatus = await fetch(`${base}/stoa/v1/status`, {
    headers: {
      Authorization: `Bearer ${companionToken}`,
      "X-Stoa-Client-Id": "mob-e2e-1",
      "X-Stoa-Device-Name": "E2E Phone",
    },
  });
  assert(okStatus.status === 200, `Expected 200 on /stoa/v1/status, got ${okStatus.status}`);

  gwProc.stdin.write(`${JSON.stringify({ type: "revoke_peer", clientId: "mob-e2e-1" })}\n`);
  await new Promise((r) => setTimeout(r, 120));

  const revokedStatus = await fetch(`${base}/stoa/v1/status`, {
    headers: {
      Authorization: `Bearer ${companionToken}`,
      "X-Stoa-Client-Id": "mob-e2e-1",
    },
  });
  assert(revokedStatus.status === 403, `Expected 403 after revoke_peer, got ${revokedStatus.status}`);

  const unrevokePin = await fetch(`${base}/stoa/v1/pair-pin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Stoa-Client-Id": "mob-e2e-1" },
    body: JSON.stringify({ pin: pairPin }),
  });
  assert(unrevokePin.status === 200, `Expected 200 on re-pair PIN, got ${unrevokePin.status}`);

  const restoredStatus = await fetch(`${base}/stoa/v1/status`, {
    headers: {
      Authorization: `Bearer ${companionToken}`,
      "X-Stoa-Client-Id": "mob-e2e-1",
    },
  });
  assert(restoredStatus.status === 200, `Expected 200 after PIN un-revoke, got ${restoredStatus.status}`);

  // 7. Clean stdin EOF shutdown
  gwProc.stdin.end();
  const exitCode = await Promise.race([
    gwProc.exited,
    new Promise<number>((r) => setTimeout(() => r(-1), 3000)),
  ]);
  assert(exitCode === 0, `Expected clean exit 0 on stdin EOF, got ${exitCode}`);

  console.log(
    "✓ Gateway E2E passed (401 auth, 403 Origin, /v1/models, /v1/messages, /pair-pin 401/200, revoke 403 + PIN un-revoke, clean stdin-EOF exit)",
  );
} finally {
  try {
    gwProc.kill();
  } catch {
    // ignore
  }
  mockServer.stop(true);
}
