#!/usr/bin/env bun
/**
 * Real localhost end-to-end integration test for Stoa's embedded Local AI Gateway.
 * Spawns the actual `EMBEDDED_GATEWAY_SCRIPT` on an ephemeral localhost port against
 * a mock OpenAI upstream server and verifies:
 *  - 401 when Authorization / x-api-key is missing
 *  - 403 when cross-origin browser `Origin` header is sent
 *  - 200 on `/v1/models` with valid Bearer token
 *  - 200 on `/v1/messages` Anthropic Messages API translation round-trip
 *  - Cancellation, failover, images, usage and stop reasons on both chat endpoints
 *  - Phone commands: encrypted only, single use, approval id required, no remote switch to Auto
 *  - Clean shutdown on stdin EOF (zero orphan processes)
 */
import { decryptE2eeJson, encryptE2eeJson, generateE2eeKey } from "../src/e2ee.ts";
import { EMBEDDED_GATEWAY_SCRIPT } from "../src/gateway-script.ts";

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`✗ E2E assertion failed: ${msg}`);
    process.exit(1);
  }
}

let upstreamCancelled = false;
let upstreamRequests = 0;
let lastUpstreamBody: Record<string, unknown> = {};
const sse = (events: unknown[], tail = "\n\n") =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}`).join("\n\n") + tail, {
    headers: { "Content-Type": "text/event-stream" },
  });

const mockServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/busy/v1/chat/completions") return new Response("busy", { status: 429 });
    if (url.pathname === "/v1/chat/completions") {
      const body = (await req.json()) as { model?: string };
      upstreamRequests += 1;
      lastUpstreamBody = body;
      if (body.model === "hang" || JSON.stringify(body).includes("HANG")) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
            },
            cancel() {
              upstreamCancelled = true;
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (JSON.stringify(body).includes("STREAM_LIMIT")) {
        // No trailing newline: the usage event must still count
        return sse(
          [
            { choices: [{ delta: { content: "cut" } }] },
            { choices: [{ delta: {}, finish_reason: "length" }] },
            { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
          ],
          "",
        );
      }
      if (JSON.stringify(body).includes("STREAM_ERROR")) {
        return sse([{ choices: [{ delta: { content: "x" } }] }, { error: { message: "overloaded" } }]);
      }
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
const e2eeKey = generateE2eeKey();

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
      e2eeKey,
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
  let stdoutLog = buf;
  void (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      stdoutLog += dec.decode(value, { stream: true });
    }
  })().catch(() => undefined);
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

  // 6. Companion peer revocation -> 403, and the same PIN does not undo it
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

  const revokedPin = await fetch(`${base}/stoa/v1/pair-pin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Stoa-Client-Id": "mob-e2e-1" },
    body: JSON.stringify({ pin: pairPin }),
  });
  const { token: sameToken } = (await revokedPin.json()) as { token?: string };
  const stillRevoked = await fetch(`${base}/stoa/v1/status`, {
    headers: { Authorization: `Bearer ${sameToken}`, "X-Stoa-Client-Id": "mob-e2e-1" },
  });
  assert(stillRevoked.status === 403, `The old PIN must not undo a revocation, got ${stillRevoked.status}`);

  // 7. Phone commands
  const phone = { Authorization: `Bearer ${companionToken}`, "X-Stoa-Client-Id": "mob-e2e-2" };
  const command = (body: unknown) =>
    fetch(`${base}/stoa/v1/command`, { method: "POST", headers: phone, body: JSON.stringify(body) });
  const seal = (payload: Record<string, unknown>) => encryptE2eeJson(payload, e2eeKey, "command");
  assert((await command({ type: "prompt", text: "plain" })).status === 400, "Plaintext command accepted");
  const legacy = await fetch(`${base}/stoa/v1/prompt`, { method: "POST", headers: phone, body: '{"text":"x"}' });
  assert(legacy.status === 404, `Plaintext prompt route still exists: ${legacy.status}`);
  const once = await seal({ type: "prompt", text: "hello-from-phone" });
  assert((await command(once)).status === 202, "Encrypted prompt refused");
  assert((await command(once)).status === 400, "Replayed command accepted");
  const auto = await command(await seal({ type: "set_permission", mode: "auto" }));
  assert(auto.status === 400, "Phone could switch the desktop to Auto");
  const noId = await command(await seal({ type: "approval", decision: "allow-once" }));
  assert(noId.status === 400, "Approval without id accepted");
  const withId = await command(
    await seal({ type: "approval", approvalId: "approval-1", decision: "allow-once" }),
  );
  assert(withId.status === 202, "Approval with id refused");
  const badThread = await command(await seal({ type: "load_session", sessionId: "../secrets" }));
  assert(badThread.status === 400, "A thread id that is a path was accepted");
  const badTarget = await command(await seal({ type: "prompt", text: "x", sessionId: "../secrets" }));
  assert(badTarget.status === 400, "A prompt for a thread id that is a path was accepted");
  const goodThread = await command(await seal({ type: "load_session", sessionId: "thread-1" }));
  assert(goodThread.status === 202, "Loading a thread refused");
  const noQuestion = await command(await seal({ type: "answer", text: "yes" }));
  assert(noQuestion.status === 400, "Answer without a question id accepted");
  const answer = await command(await seal({ type: "answer", questionId: "question-1", text: "yes" }));
  assert(answer.status === 202, "Answer refused");
  await Bun.sleep(100);
  assert(stdoutLog.includes('"questionId":"question-1"'), "Question id lost");
  assert(stdoutLog.includes('"sessionId":"thread-1"'), "Thread id lost");
  assert(stdoutLog.split("hello-from-phone").length === 2, "Prompt must reach the desktop exactly once");
  assert(stdoutLog.includes('"approvalId":"approval-1"'), "Approval id lost");

  gwProc.stdin.write(`${JSON.stringify({ type: "state", snapshot: { modelName: "m1", sessions: [] } })}\n`);
  await Bun.sleep(100);
  const status = (await (await fetch(`${base}/stoa/v1/status`, { headers: phone })).json()) as {
    version: string;
    state: { iv?: string; ct?: string };
  };
  const statusSince = async (version: string) =>
    (await (
      await fetch(`${base}/stoa/v1/status`, { headers: { ...phone, "X-Stoa-State": version } })
    ).json()) as { version: string; state: unknown };
  assert((await statusSince(status.version)).state === null, "An unchanged state was sent again");
  gwProc.stdin.write(`${JSON.stringify({ type: "state", snapshot: { modelName: "m2" } })}\n`);
  await Bun.sleep(100);
  const changed = await statusSince(status.version);
  assert(changed.state !== null && changed.version !== status.version, "A changed state was not sent");
  const state = await decryptE2eeJson<{ modelName: string }>(status.state, e2eeKey, "state");
  assert(state?.modelName === "m1", "Phone cannot open the desktop state");

  // 8. Client disconnect cancels the upstream request, on both endpoints
  for (const route of ["/v1/chat/completions", "/v1/messages"]) {
    upstreamCancelled = false;
    const ac = new AbortController();
    const res = await fetch(`${base}${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: ac.signal,
      body: JSON.stringify({ model: "x", stream: true, messages: [{ role: "user", content: "HANG" }] }),
    });
    await res.body?.getReader().read();
    ac.abort();
    for (let i = 0; i < 30 && !upstreamCancelled; i++) await Bun.sleep(50);
    assert(upstreamCancelled, `${route}: upstream kept running after the client left`);
  }

  // 9. Anthropic translation details
  const messages = (body: Record<string, unknown>) =>
    fetch(`${base}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": token },
      body: JSON.stringify({ model: "stoa-local", max_tokens: 9, ...body }),
    });
  const limited = await (
    await messages({ stream: true, messages: [{ role: "user", content: "STREAM_LIMIT" }] })
  ).text();
  assert(limited.includes('"stop_reason":"max_tokens"'), "max_tokens stop reason lost");
  assert(limited.includes('"input_tokens":7,"output_tokens":3'), "Streaming usage lost");
  const failed = await (
    await messages({ stream: true, messages: [{ role: "user", content: "STREAM_ERROR" }] })
  ).text();
  assert(failed.includes("event: error") && failed.includes("overloaded"), "Mid-stream error lost");
  assert(!failed.includes("message_stop"), "Failed stream reported as complete");
  await messages({
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } },
        ],
      },
    ],
  });
  assert(
    JSON.stringify(lastUpstreamBody).includes('"url":"data:image/png;base64,QUJD"'),
    "Image block dropped",
  );

  // 10. A busy cloud provider fails over
  gwProc.stdin.write(
    `${JSON.stringify({
      type: "router_config",
      cloudUpstream: `http://127.0.0.1:${mockServer.port}/busy`,
      cloudApiKey: "k",
      cloudModel: "primary",
      failoverCandidates: [
        { baseUrl: `http://127.0.0.1:${mockServer.port}`, apiKey: "k2", model: "backup", label: "b" },
      ],
    })}\n`,
  );
  await Bun.sleep(100);
  const before = upstreamRequests;
  const viaBackup = await messages({ model: "stoa-cloud", messages: [{ role: "user", content: "hi" }] });
  assert(viaBackup.status === 200, `Expected failover to answer, got ${viaBackup.status}`);
  assert(upstreamRequests === before + 1 && lastUpstreamBody.model === "backup", "Failover target not used");

  // 11. Guesses sent at once share one limit
  const guesses = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      fetch(`${base}/stoa/v1/pair-pin`, {
        method: "POST",
        body: JSON.stringify({ pin: String(100000 + i) }),
      }).then((r) => r.status),
    ),
  );
  assert(guesses.filter((s) => s === 401).length <= 6, `Too many PIN guesses checked: ${guesses}`);

  // 12. Clean stdin EOF shutdown
  gwProc.stdin.end();
  const exitCode = await Promise.race([
    gwProc.exited,
    new Promise<number>((r) => setTimeout(() => r(-1), 3000)),
  ]);
  assert(exitCode === 0, `Expected clean exit 0 on stdin EOF, got ${exitCode}`);

  console.log(
    "✓ Gateway E2E passed (auth, Origin, models, messages translation, PIN pairing, revocation, encrypted commands, cancellation, failover, clean exit)",
  );
} finally {
  try {
    gwProc.kill();
  } catch {
    // ignore
  }
  mockServer.stop(true);
}
