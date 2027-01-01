#!/usr/bin/env bun
/**
 * Real localhost end-to-end integration test for Stoa's embedded Local AI Gateway.
 * Spawns the actual `EMBEDDED_GATEWAY_SCRIPT` on an ephemeral localhost port against
 * a mock OpenAI upstream server and verifies:
 *  - 401 when Authorization / x-api-key is missing
 *  - 403 when cross-origin browser `Origin` header is sent, or a foreign or no Host
 *  - The API token opens nothing for phones, and the phones' token nothing else
 *  - 200 on `/v1/models` with valid Bearer token
 *  - 200 on `/v1/messages` Anthropic Messages API translation round-trip
 *  - Cancellation, failover, images, usage and stop reasons on both chat endpoints
 *  - 6-digit pairing: nothing readable on the wire, one-time codes, limited guesses
 *  - Relay: tells why it cannot connect, sends missed notifications later, refuses commands for an earlier run
 *  - Phone commands: encrypted only, single use, for this run only, approval id required, no remote switch to Auto
 *  - The screen: refused on every path while it is off, and no clicks in read-only mode
 *  - A malformed relay message is ignored, and a screen stream that is restarted runs once
 *  - MCP memories, secret masking on the way to the cloud, streamed tool calls
 *  - Clean shutdown on stdin EOF (zero orphan processes)
 *
 * The gateway runs under Bun, or under the program named as the argument: `bun scripts/test-gateway-e2e.ts node`.
 */
import http from "node:http";
import { rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GENERATED_FILE, generateGatewayScript } from "../apps/gateway/build.ts";
import { decryptE2eeJson, encryptE2eeJson, generateE2eeKey } from "../apps/stoa/src/e2ee.ts";
import type { CommandAnswer, GatewayConfig, GatewayMessage } from "../apps/stoa/src/gateway-protocol.ts";
import { EMBEDDED_GATEWAY_SCRIPT } from "../apps/stoa/src/gateway-script.ts";
import { pairWithPin, PinPairError } from "../apps/stoa/src/pin-pairing.ts";

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`✗ E2E assertion failed: ${msg}`);
    process.exit(1);
  }
}

const generated = await Bun.file(GENERATED_FILE).text();
assert(generated === (await generateGatewayScript()), "apps/stoa/src/gateway-script.ts is stale: run `bun apps/gateway/build.ts`");

const runtime = process.argv[2] ?? process.execPath;
// Write scripts to temp .mjs files rather than `-e <script>` so bundles >128 KiB never hit Linux MAX_ARG_STRLEN (E2BIG).
const scriptTmpDir = await mkdtemp(path.join(os.tmpdir(), "stoa-e2e-scripts-"));
let scriptSeq = 0;
process.on("exit", () => {
  try {
    rmSync(scriptTmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors on exit
  }
});
const spawnGateway = (script = EMBEDDED_GATEWAY_SCRIPT) => {
  const file = path.join(scriptTmpDir, `gw-${++scriptSeq}.mjs`);
  writeFileSync(file, script);
  return Bun.spawn([runtime, file], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
};

const token = "stoa-e2e-secret-token-123456";
const companionToken = "stoa-e2e-companion-token-654321";
const baseConfig: Omit<GatewayConfig, "port"> = {
  dataDir: "",
  localUpstream: "",
  cloudUpstream: "",
  cloudApiKey: "",
  cloudModel: "mock-model",
  authToken: token,
  companionToken,
  e2eeKey: "",
  pairPin: "",
  allowLan: false,
  keepAwake: false,
  relayOrigin: "",
  relaySecret: "",
  relayRoomId: "",
  desktopSecret: "",
  phoneScreenControl: false,
};

/** Runs `work` as a phone whose clock is this far off. */
async function withClockOff<T>(ms: number, work: () => Promise<T>): Promise<T> {
  const realNow = Date.now;
  Date.now = () => realNow() + ms;
  try {
    return await work();
  } finally {
    Date.now = realNow;
  }
}

/** The gateway on a Mac whose programs are stand-ins: every picture takes 400 ms and differs from the last. */
const scriptWithFakeScreen = (pictureNo: string) => EMBEDDED_GATEWAY_SCRIPT.replace(
  'import { execFile, execFileSync, spawn as spawnChild } from "node:child_process";',
  `import { writeFileSync } from "node:fs";
  import { EventEmitter } from "node:events";
  Object.defineProperty(globalThis.process, "platform", { value: "darwin" });
  const spawnChild = () => new EventEmitter();
  let pictures = 0;
  const execFile = (program, args, _options, done) => {
    const isPicture = program.endsWith("screencapture");
    if (isPicture) console.log("picture-taken");
    if (isPicture) writeFileSync(args.at(-1), Buffer.alloc(30000, ${pictureNo}));
    setTimeout(() => done(null, { stdout: "{}", stderr: "" }), isPicture ? 400 : 0);
  };`,
);
const SCRIPT_WITH_FAKE_SCREEN = scriptWithFakeScreen("++pictures");
assert(SCRIPT_WITH_FAKE_SCREEN !== EMBEDDED_GATEWAY_SCRIPT, "The stand-ins for the Mac's programs are not in place");

type GatewayInput = GatewayConfig | GatewayMessage | { type: "state"; snapshot: object };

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
      if (JSON.stringify(body).includes("STREAM_TOOL")) {
        const call = (fn: object) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: fn }] } }] });
        return sse([
          call({ name: "read_file", arguments: '{"path":' }),
          call({ arguments: '"/a"}' }),
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ]);
      }
      if (JSON.stringify(body).includes("STREAM_ERROR")) {
        return sse([{ choices: [{ delta: { content: "x" } }] }, { error: { message: "overloaded" } }]);
      }
      if (JSON.stringify(body).includes("STREAM_CUT")) return sse([{ choices: [{ delta: { content: "x" } }] }]);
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
  type Message = Record<string, unknown> & { type: string; iv?: string; ct?: string; delta?: boolean };
  type Socket = import("bun").ServerWebSocket<undefined> | null;
  let refusal: string | null = "relay_secret";
  let protocols = "";
  // Set in a callback, which the compiler does not see
  let socket = null as Socket;
  const received: Message[] = [];
  const relayHits: string[] = [];
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      relayHits.push(`${req.method} ${new URL(req.url).pathname} upgrade=${req.headers.get("upgrade") ?? "-"}`);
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
  const start = (script?: string, dataDir = "") => {
    const diagPreamble = `const __origFetch = globalThis.fetch;
globalThis.fetch = async (...args) => {
  try { return await __origFetch(...args); }
  catch (e) { console.error("[e2e-fetch-err]", String(args[0]), e && e.stack ? e.stack : String(e), e && e.cause ? "cause=" + String(e.cause) : ""); throw e; }
};\n`;
    const proc = spawnGateway(diagPreamble + (script ?? EMBEDDED_GATEWAY_SCRIPT));
    let out = "";
    let err = "";
    void (async () => {
      for await (const chunk of proc.stdout) out += new TextDecoder().decode(chunk);
    })();
    void (async () => {
      for await (const chunk of proc.stderr) err += new TextDecoder().decode(chunk);
    })();
    const send = (msg: GatewayInput) => {
      proc.stdin.write(`${JSON.stringify(msg)}\n`);
      proc.stdin.flush();
    };
    send({
      ...baseConfig,
      dataDir,
      port: 28000 + Math.floor(Math.random() * 9000),
      desktopSecret: "stoa-e2e-desktop-secret-777777",
      e2eeKey: key,
      relayOrigin: `http://127.0.0.1:${relay.port}`,
      relayRoomId: "d1-00000000000000000000000000000001",
    });
    return { proc, send, out: () => out, err: () => err };
  };
  let gateway = start();
  const until = async (done: () => boolean, what: string) => {
    for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(50);
    assert(
      done(),
      `${what} (hits=${JSON.stringify(relayHits)}, stdout=${JSON.stringify(gateway.out().slice(-400))}, stderr=${JSON.stringify(gateway.err().slice(-800))})`,
    );
  };
  const waiting = { pendingApproval: { id: "approval-9" }, sessions: [] };
  const events = () => received.filter((m) => m.type === "notify").map((m) => m.event);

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
    // Encrypting takes the state longer than the notification
    const states = () => received.filter((m) => m.kind === "state").length;
    await until(() => states() > 0, "No state after the connection");
    const before = states();
    socket?.close(1012);
    await until(() => states() > before, "No reconnection");
    assert(events().length === 1, "The same approval was announced twice");

    // Several conversations: which of their requests is sent depends on the one the phone looks at
    const tell = async (snapshot: object, count: number, what: string) => {
      gateway.send({ type: "state", snapshot: { sessions: [], ...snapshot } });
      await Bun.sleep(300);
      assert(events().length === count, `${what}: ${events()}`);
    };
    const running = { isGenerating: true, generatingSessionId: "a", runningIds: ["a", "b"] };
    await tell({ ...running, pendingApproval: { id: "approval-10" } }, 2, "Another request is not announced");
    await tell({ ...running, pendingApproval: { id: "approval-9" } }, 2, "A known request is announced again");
    await tell({ ...running, generatingSessionId: "b" }, 2, "Looking at another conversation is taken for a reply");
    await tell({ ...running, runningIds: ["b"], generatingSessionId: "b" }, 3, "A finished reply is not announced");
    assert(events().at(-1) === "reply", `Unexpected notifications: ${events()}`);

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
    socket = null as Socket;
    gateway = start();
    gateway.send({ type: "state", snapshot: { sessions: [] } });
    await until(() => received.some((m) => m.kind === "state"), "No connection after the restart");
    const secondRun = await runOf();
    assert(secondRun !== firstRun, "Two runs have the same name");
    type Ack = CommandAnswer & { id: string };
    const deliver = async (envelope: { iv: string }) => {
      socket?.send(JSON.stringify(envelope));
      let ack: Ack | null = null;
      for (let i = 0; i < 60 && !ack; i++) {
        await Bun.sleep(50);
        for (const m of received.filter((r) => r.kind === "ack")) {
          const opened = await decryptE2eeJson<Ack>(m, key, "ack");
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

    const wrongClock = await deliver(
      await withClockOff(-200_000, () => command({ type: "abort", _epoch: secondRun })),
    );
    assert(wrongClock?.code === "clock", "A wrong clock is not named as the reason");

    // The screen. Nothing here may be allowed to run: it would capture and click on this computer
    const refusalOf = async (payload: Record<string, unknown>) =>
      (await deliver(await command({ ...payload, _epoch: secondRun })))?.code;
    const click = { type: "screen_input", action: "click", x: 0, y: 0 };
    for (const payload of [click, { type: "screen_control", action: "start" }, { type: "screen_control", action: "snapshot" }]) {
      assert((await refusalOf(payload)) === "screen_off", `The screen is off, but not for ${JSON.stringify(payload)}`);
    }
    gateway.send({ type: "screen_access", enabled: true });
    for (const permissionMode of [undefined, "readonly"]) {
      gateway.send({ type: "state", snapshot: { sessions: [], permissionMode } });
      await Bun.sleep(50);
      assert((await refusalOf(click)) === "read_only", `A click was accepted in mode ${permissionMode}`);
    }
    gateway.send({ type: "screen_access", enabled: false });
    await until(() => received.some((m) => m.kind === "screen_frame"), "A watching phone is not told that the screen is off");
    const last = await decryptE2eeJson<{ code: string }>(received.find((m) => m.kind === "screen_frame") ?? {}, key, "screen_frame");
    assert(last?.code === "screen_off", "The last picture does not say why it is the last");
    assert((await refusalOf(click)) === "screen_off", "The screen stayed on after it was turned off");

    for (const bad of ["null", "7", '{"type":"peers"}', '{"type":"peers","peers":[null]}', '{"type":"e2ee","iv":{}}', '{"type":"e2ee"}']) {
      socket?.send(bad);
    }
    const afterBad = await deliver(await command({ type: "prompt", text: "still-here", _epoch: secondRun }));
    assert(afterBad?.ok === true, "A malformed relay message ended the gateway");

    socket?.send(JSON.stringify({ type: "too_large", limit: 1000 }));
    await until(() => gateway.out().includes('"__stoa_too_large":1000'), "The desktop does not learn that its state was refused");

    // A stream that is stopped and started while a picture is being taken
    gateway.proc.stdin.end();
    await gateway.proc.exited;
    received.length = 0;
    const screenDir = await mkdtemp(path.join(os.tmpdir(), "stoa-e2e-"));
    gateway = start(SCRIPT_WITH_FAKE_SCREEN, screenDir);
    gateway.send({ type: "state", snapshot: { sessions: [], permissionMode: "ask" } });
    gateway.send({ type: "screen_access", enabled: true });
    await until(() => received.some((m) => m.kind === "state"), "No connection for the screen");
    const screenRun = await runOf();
    const control = async (action: string) => {
      const ack = await deliver(await command({ type: "screen_control", action, _epoch: screenRun }));
      assert(ack?.ok === true, `The screen command ${action} was refused`);
    };
    const pictures = () => received.filter((m) => m.kind === "screen_frame").length;
    const picturesIn = async (ms: number) => {
      const before = pictures();
      await Bun.sleep(ms);
      return pictures() - before;
    };
    await control("start");
    const single = await picturesIn(6000);
    for (let i = 0; i < 4; i++) {
      await control("stop");
      await control("start");
    }
    const restarted = await picturesIn(6000);
    assert(single > 2 && restarted <= single + 1, `Restarting the stream added another one: ${single}, then ${restarted} pictures`);
    await control("stop");
    await Bun.sleep(500);
    assert((await picturesIn(1500)) === 0, "The stream goes on after it was stopped");

    // Two phones, and a screen on which nothing moves
    gateway.proc.stdin.end();
    await gateway.proc.exited;
    received.length = 0;
    gateway = start(scriptWithFakeScreen("pictures"), screenDir);
    gateway.send({ type: "state", snapshot: { sessions: [], permissionMode: "ask" } });
    gateway.send({ type: "screen_access", enabled: true });
    await until(() => received.some((m) => m.kind === "state"), "No connection for the unchanging screen");
    const stillRun = await runOf();
    const watch = async (action: string, viewerId?: string) => {
      const ack = await deliver(await command({ type: "screen_control", action, viewerId, _epoch: stillRun }));
      assert(ack?.ok === true, `The screen command ${action} was refused`);
    };
    await watch("start", "phone-1");
    assert((await picturesIn(3000)) === 1, "An unchanged screen was sent again");
    await watch("start", "phone-2");
    assert((await picturesIn(1500)) === 1, "A second viewer of an unchanged screen gets no picture");
    await watch("stop", "phone-1");
    // Older phones give no name
    await watch("stop");
    const checks = () => gateway.out().split("picture-taken").length;
    const checksBefore = checks();
    await Bun.sleep(3000);
    assert(checks() > checksBefore, "One phone closing the view ended the stream of the other");
    await watch("stop", "phone-2");
    await Bun.sleep(500);
    const checksAfter = checks();
    await Bun.sleep(2500);
    assert(checks() === checksAfter, "The stream goes on after its last viewer left");
    await rm(screenDir, { recursive: true, force: true });

    // Closed for good: no more attempts
    socket?.close(4001, "room closed");
    await until(() => gateway.out().includes('"reason":"room_closed"'), "A closed room is not reported");
  } finally {
    gateway.proc.kill();
    relay.stop(true);
  }
}

const gwPort = 18000 + Math.floor(Math.random() * 9000);
const pairPin = "482910";
const e2eeKey = generateE2eeKey();

const gwProc = spawnGateway();
const dataDir = await mkdtemp(path.join(os.tmpdir(), "stoa-e2e-"));
const send = (msg: GatewayInput) => gwProc.stdin.write(`${JSON.stringify(msg)}\n`);

try {
  const config: GatewayConfig = {
    ...baseConfig,
    dataDir,
    port: gwPort,
    localUpstream: `http://127.0.0.1:${mockServer.port}`,
    pairPin,
    e2eeKey,
    allowLan: true,
  };
  send(config);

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

  const statusForHost = (headers: http.OutgoingHttpHeaders) =>
    new Promise<number>((resolve, reject) => {
      const req = http.get(
        { host: "127.0.0.1", port: gwPort, path: "/v1/models", headers: { Authorization: `Bearer ${token}`, ...headers } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
    });
  assert((await statusForHost({ Host: `evil.example:${gwPort}` })) === 403, "A foreign Host was accepted");
  const otherToken = async (route: string, bearer: string) =>
    (await fetch(`${base}${route}`, { headers: { Authorization: `Bearer ${bearer}` } })).status;
  assert((await otherToken("/stoa/v1/status", token)) === 401, "The API token opens the phone routes");
  assert((await otherToken("/v1/models", companionToken)) === 401, "The phones' token opens the API");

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
  assert((await tryPin("000000")) === "wrong", "A wrong code was accepted");
  // Two phones at once: a code is good for one of them
  const both = await Promise.all([tryPin(pairPin), tryPin(pairPin)]);
  assert(both.filter((r) => typeof r === "object").length === 1, "One code paired two phones");
  const paired = both.find((r) => typeof r === "object");
  assert(
    paired && typeof paired === "object" && paired.token === companionToken && paired.e2eeKey === e2eeKey && paired.name,
    `Pairing with the right code failed: ${JSON.stringify(paired)}`,
  );
  const seen = wire.join("");
  for (const secret of [companionToken, e2eeKey, pairPin]) {
    assert(!seen.includes(secret), "A pairing secret or the code was readable on the network");
  }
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

  send({ type: "revoke_peer", clientId: "mob-e2e-1" });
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
  let run = "";
  const seal = (payload: Record<string, unknown>) => encryptE2eeJson({ _epoch: run, ...payload }, e2eeKey, "command");
  // The first command of a phone names no run: it is refused, and told the name
  const nameless = await command(await seal({ type: "prompt", text: "nameless-command" }));
  assert(nameless.status === 409, `A command that names no run got ${nameless.status}`);
  const told = await decryptE2eeJson<CommandAnswer & { _epoch: string }>(
    (await nameless.json()) as Record<string, string>,
    e2eeKey,
    "ack",
  );
  assert(told?.stale === true && told._epoch, "The phone does not learn the name of the run");
  run = told?._epoch ?? "";
  const wrongClock = await command(await withClockOff(200_000, () => seal({ type: "abort" })));
  assert(((await wrongClock.json()) as CommandAnswer).code === "clock", "A wrong clock is not named as the reason");
  const frame = await fetch(`${base}/stoa/v1/screen/frame`, { headers: phone });
  const frameError = ((await frame.json()) as { error?: { code?: string } }).error;
  assert(frame.status === 403 && frameError?.code === "screen_off", "The screen is sent although it is off");
  const click = await command(await seal({ type: "screen_input", action: "click", x: 0, y: 0 }));
  assert(((await click.json()) as CommandAnswer).code === "screen_off", "A click was accepted although the screen is off");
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

  // As much as the relay takes, in Chinese: the direct way must carry the same state
  const bigText = "很长的内容".repeat(100_000);
  send({ type: "state", snapshot: { modelName: "big", sessions: [], workspaceDir: bigText } });
  await Bun.sleep(300);
  const big = (await (await fetch(`${base}/stoa/v1/status`, { headers: phone })).json()) as { state: { iv: string; ct: string } };
  const opened = await decryptE2eeJson<{ workspaceDir: string }>(big.state, e2eeKey, "state");
  assert(opened?.workspaceDir === bigText, "A large state does not arrive over Wi-Fi");

  send({ type: "state", snapshot: { modelName: "m1", sessions: [] } });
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
  send({ type: "state", snapshot: { modelName: "m2" } });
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
  const cut = await (await messages({ stream: true, messages: [{ role: "user", content: "STREAM_CUT" }] })).text();
  assert(cut.includes("event: error") && !cut.includes("message_stop"), "A stream that stopped midway was reported as complete");

  const requestsBeforeCount = upstreamRequests;
  const countAt = (route: string) =>
    fetch(`${base}${route}`, {
      method: "POST",
      headers: { "x-api-key": token },
      body: JSON.stringify({ model: "stoa-local", messages: [{ role: "user", content: "how long is this" }] }),
    });
  const counted = (await (await countAt("/v1/messages/count_tokens?beta=true")).json()) as { input_tokens?: number };
  assert((counted.input_tokens ?? 0) > 0, `Tokens were not counted: ${JSON.stringify(counted)}`);
  assert((await countAt("/v1/messages/batches")).status === 404, "An unknown path below /v1/messages was answered");
  assert(upstreamRequests === requestsBeforeCount, "Counting tokens ran the model");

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

  const tool = await (await messages({ stream: true, messages: [{ role: "user", content: "STREAM_TOOL" }] })).text();
  assert(tool.includes('"type":"tool_use"') && tool.includes('"name":"read_file"'), "Streamed tool call lost");
  assert(tool.split("input_json_delta").length === 3, "The arguments of a streamed tool call were lost");
  assert(tool.includes('"stop_reason":"tool_use"'), "Stop reason of a tool call lost");

  // Memories over MCP
  await Bun.write(path.join(dataDir, "index.json"), JSON.stringify({ settings: { memories: [] }, threads: [] }));
  const mcp = async (name: string, args: Record<string, unknown>) =>
    (
      await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
    ).text();
  await mcp("stoa_add_memory", { content: "e2e prefers tea" });
  assert((await mcp("stoa_list_memories", {})).includes("e2e prefers tea"), "A saved memory is not listed");
  assert(/"__stoa_remote":"add_memory".*e2e prefers tea/.test(stdoutLog), "The desktop is not told about a new memory");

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

  const secretKey = `sk-${"a1B2".repeat(12)}`;
  await messages({ model: "stoa-cloud", messages: [{ role: "user", content: `my key is ${secretKey}` }] });
  assert(JSON.stringify(lastUpstreamBody).includes("my key is"), "The request did not reach the cloud");
  assert(!JSON.stringify(lastUpstreamBody).includes(secretKey), "A secret left this computer in the clear");

  // 11. Guesses sent at once share one limit, and a proof is good for one try
  const guess = async () => {
    const hello = await postPin({ pub: await somePublicKey() });
    return (await postPin({ id: hello.body.id, proof: "x" })).status;
  };
  const guesses: number[] = [];
  for (let i = 0; i < 3; i++) guesses.push(...(await Promise.all([guess(), guess(), guess()])));
  assert(guesses.filter((s) => s === 401).length <= 6, `Too many PIN guesses checked: ${guesses}`);
  assert(guesses.includes(429), "Guessing was not slowed down");

  // Proofs without a session check no guess, so they must not lock the code for everybody
  for (let i = 0; i < 40; i++) {
    const { status } = await postPin({ id: `nobody-${i}`, proof: "x" });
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
  await rm(dataDir, { recursive: true, force: true });
}
