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
 *  - 6-digit pairing: nothing readable on the wire, one-time codes, limited guesses, no secrets for old phones
 *  - Relay: tells why it cannot connect, sends missed notifications later, refuses commands for an earlier run
 *  - Phone commands: encrypted only, single use, approval id required, no remote switch to Auto
 *  - Clean shutdown on stdin EOF (zero orphan processes)
 */
import { decryptE2eeJson, encryptE2eeJson, generateE2eeKey } from "../src/e2ee.ts";
import { EMBEDDED_GATEWAY_SCRIPT } from "../src/gateway-script.ts";
import { pairWithPin, PinPairError } from "../src/pin-pairing.ts";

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

async function somePublicKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
}

/** The gateway against a stand-in relay that first refuses, then accepts, then restarts. */
async function testRelay(): Promise<void> {
  type Message = Record<string, unknown> & { type: string };
  let refusal: string | null = "relay_secret";
  let protocols = "";
  let socket: import("bun").ServerWebSocket<undefined> | null = null;
  const received: Message[] = [];
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      if (refusal) return Response.json({ error: { code: refusal, message: "no" } }, { status: 403 });
      if (new URL(req.url).pathname.endsWith("/status")) return Response.json({ ok: true });
      protocols = req.headers.get("Sec-WebSocket-Protocol") ?? "";
      const upgraded = server.upgrade(req, { headers: { "Sec-WebSocket-Protocol": "stoa.v2" } });
      return upgraded ? undefined : new Response("", { status: 400 });
    },
    websocket: {
      open: (ws) => void (socket = ws),
      message: (_ws, data) => {
        if (String(data) !== "ping") received.push(JSON.parse(String(data)) as Message);
      },
    },
  });
  const key = generateE2eeKey();
  const start = () => {
    const proc = Bun.spawn([process.execPath, "-e", EMBEDDED_GATEWAY_SCRIPT], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    let out = "";
    void (async () => {
      for await (const chunk of proc.stdout) out += new TextDecoder().decode(chunk);
    })();
    const send = (msg: unknown) => {
      proc.stdin.write(`${JSON.stringify(msg)}\n`);
      proc.stdin.flush();
    };
    send({
      port: 28000 + Math.floor(Math.random() * 9000),
      dataDir: "",
      authToken: "stoa-e2e-secret-token-123456",
      companionToken: "stoa-e2e-companion-token-654321",
      desktopSecret: "stoa-e2e-desktop-secret-777777",
      e2eeKey: key,
      relayOrigin: `http://127.0.0.1:${relay.port}`,
      relayRoomId: "room-e2e-0001",
    });
    return { proc, send, out: () => out };
  };
  const until = async (done: () => boolean, what: string) => {
    for (let i = 0; i < 160 && !done(); i++) await Bun.sleep(50);
    assert(done(), what);
  };
  const waiting = { pendingApproval: { id: "approval-9" }, sessions: [] };
  const events = () => received.filter((m) => m.type === "notify").map((m) => m.event);

  let gateway = start();
  try {
    await until(() => gateway.out().includes('"reason":"relay_secret"'), "The reason for the refusal is lost");
    // Asked for while the relay was out of reach
    gateway.send({ type: "state", snapshot: waiting });
    await Bun.sleep(100);
    refusal = null;
    await until(() => gateway.out().includes('"__stoa_relay":"connected"'), "Never reported as connected");
    await until(() => events().length > 0, "A notification from before the connection was lost");
    assert(events().join() === "approval", `Unexpected notifications: ${events()}`);
    const desk = Buffer.from("stoa-e2e-desktop-secret-777777").toString("base64url");
    assert(protocols.includes(`desk.${desk}`), "The desktop did not prove itself to the relay");
    socket?.close(1012);
    await until(() => received.filter((m) => m.kind === "state").length > 1, "No reconnection");
    assert(events().length === 1, "The same approval was announced twice");

    // A command the relay kept from before a restart
    const runOf = async () => {
      const states = received.filter((m) => m.kind === "state" && !m.delta);
      const state = await decryptE2eeJson<{ _epoch: string }>(states.at(-1) ?? {}, key, "state");
      return state?._epoch ?? "";
    };
    const firstRun = await runOf();
    assert(firstRun !== "", "The state does not name the gateway's run");
    const command = (payload: Record<string, unknown>) => encryptE2eeJson(payload, key, "command");
    const kept = await command({ type: "prompt", text: "kept-command", _epoch: firstRun });
    const keptOld = await command({ type: "prompt", text: "kept-old-command" });
    gateway.proc.stdin.end();
    await gateway.proc.exited;
    received.length = 0;
    socket = null;
    gateway = start();
    gateway.send({ type: "state", snapshot: { sessions: [] } });
    await until(() => received.some((m) => m.kind === "state"), "No connection after the restart");
    const secondRun = await runOf();
    assert(secondRun !== firstRun, "Two runs have the same name");
    const deliver = async (envelope: { iv: string }) => {
      socket?.send(JSON.stringify(envelope));
      let ack: { id: string; ok: boolean; stale?: boolean } | null = null;
      for (let i = 0; i < 60 && !ack; i++) {
        await Bun.sleep(50);
        for (const m of received.filter((r) => r.kind === "ack")) {
          const opened = await decryptE2eeJson<{ id: string; ok: boolean; stale?: boolean }>(m, key, "ack");
          if (opened?.id === envelope.iv) ack = opened;
        }
      }
      return ack;
    };
    for (const old of [kept, keptOld]) {
      const ack = await deliver(old);
      assert(ack?.ok === false && ack.stale === true, "A command for an earlier run was accepted");
    }
    const fresh = await deliver(await command({ type: "prompt", text: "fresh-command", _epoch: secondRun }));
    assert(fresh?.ok === true, "A command for this run was refused");
    assert(!gateway.out().includes("kept-"), "A replayed command reached the desktop");

    // Closed for good: no more attempts
    socket?.close(4001, "room closed");
    await until(() => gateway.out().includes('"reason":"room_closed"'), "A closed room is not reported");
  } finally {
    gateway.proc.kill();
    relay.stop(true);
  }
}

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

  // 5. 6-digit pairing
  const wire: string[] = [];
  const postPin = async (body: Record<string, unknown>) => {
    const res = await fetch(`${base}/stoa/v1/pair-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Stoa-Device-Name": "E2E Phone" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    wire.push(JSON.stringify(body), text);
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown> };
  };
  const tryPin = (pin: string) =>
    pairWithPin(postPin, pin).catch((err: unknown) =>
      err instanceof PinPairError ? err.code : Promise.reject(err),
    );
  const oldPhone = await postPin({ pin: pairPin });
  const oldPhoneError = oldPhone.body.error as { message: string };
  assert(oldPhone.status === 426 && oldPhoneError.message.includes("Update Stoa"), "Old phone not told to update");
  assert((await tryPin("000000")) === "wrong", "A wrong code was accepted");
  // Two phones at once: a code is good for one of them
  const both = await Promise.all([tryPin(pairPin), tryPin(pairPin)]);
  assert(both.filter((r) => typeof r === "object").length === 1, "One code paired two phones");
  const paired = both.find((r) => typeof r === "object");
  assert(
    paired && typeof paired === "object" && paired.token === companionToken && paired.e2eeKey === e2eeKey && paired.name,
    `Pairing with the right code failed: ${JSON.stringify(paired)}`,
  );
  const seen = wire.slice(2).join("");
  for (const secret of [companionToken, e2eeKey, pairPin]) {
    assert(!seen.includes(secret), "A pairing secret or the code was readable on the network");
  }
  assert(!wire.slice(0, 2)[1].includes(companionToken), "An old phone still receives the token");
  await Bun.sleep(50);
  assert(stdoutLog.includes('"__stoa_paired":"E2E Phone"'), "The desktop was not told about the new phone");
  const nextPin = /"__stoa_pin":"(\d{6})"/.exec(stdoutLog)?.[1] ?? "";
  assert(nextPin && nextPin !== pairPin, "The code did not change after use");
  assert((await tryPin(pairPin)) === "wrong", "A used code still works");

  // 6. Companion peer revocation -> 403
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
  const noReply = await command(await seal({ type: "load_work", sessionId: "thread-1" }));
  assert(noReply.status === 400, "Opening a reply's changes without its id accepted");
  const goodReply = await command(
    await seal({ type: "load_work", sessionId: "thread-1", messageId: "reply-1" }),
  );
  assert(goodReply.status === 202, "Opening a reply's changes refused");
  const noQuestion = await command(await seal({ type: "answer", text: "yes" }));
  assert(noQuestion.status === 400, "Answer without a question id accepted");
  const answer = await command(await seal({ type: "answer", questionId: "question-1", text: "yes" }));
  assert(answer.status === 202, "Answer refused");
  await Bun.sleep(100);
  assert(stdoutLog.includes('"questionId":"question-1"'), "Question id lost");
  assert(stdoutLog.includes('"sessionId":"thread-1"'), "Thread id lost");
  assert(stdoutLog.includes('"messageId":"reply-1"'), "Reply id lost");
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

  // 11. Guesses sent at once share one limit, and a proof is good for one try
  const guess = async () => {
    const hello = await postPin({ v: 2, pub: await somePublicKey() });
    return (await postPin({ v: 2, id: hello.body.id, proof: "x" })).status;
  };
  const guesses: number[] = [];
  for (let i = 0; i < 3; i++) guesses.push(...(await Promise.all([guess(), guess(), guess()])));
  assert(guesses.filter((s) => s === 401).length <= 6, `Too many PIN guesses checked: ${guesses}`);
  assert(guesses.includes(429), "Guessing was not slowed down");

  // Proofs without a session check no guess, so they must not lock the code for everybody
  for (let i = 0; i < 40; i++) {
    const { status } = await postPin({ v: 2, id: `nobody-${i}`, proof: "x" });
    assert(status === 401, `A proof without a session got ${status}`);
  }

  // 12. Clean stdin EOF shutdown
  gwProc.stdin.end();
  const exitCode = await Promise.race([
    gwProc.exited,
    new Promise<number>((r) => setTimeout(() => r(-1), 3000)),
  ]);
  assert(exitCode === 0, `Expected clean exit 0 on stdin EOF, got ${exitCode}`);

  await testRelay();

  console.log(
    "✓ Gateway E2E passed (auth, Origin, models, messages translation, PIN pairing, revocation, relay, encrypted commands, cancellation, failover, clean exit)",
  );
} finally {
  try {
    gwProc.kill();
  } catch {
    // ignore
  }
  mockServer.stop(true);
}
