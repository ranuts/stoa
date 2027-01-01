/** Runs the bundled gateway against stand-ins for the providers, for Screen Sharing and for the Mac's own programs. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  type CommandAnswer,
  type E2eeEnvelope,
  type RemoteDesktopSnapshot,
  decryptE2eeJson,
  encryptE2eeJson,
  type GatewayConfig,
  type GatewayMessage,
  generateE2eeKey,
} from "@stoa/core/protocol";
import { bundleGateway } from "../build.ts";

type Json = Record<string, unknown>;
interface Seen {
  path: string;
  headers: Headers;
  body: Json;
}

const TOKEN = "gateway-test-token-123456";
const PHONE_TOKEN = "gateway-test-phone-token-123456";
const E2EE = generateE2eeKey();

let script = "";
let seen: Seen[] = [];
let answer: (req: Seen) => Response = () => new Response("", { status: 500 });
let stopGateway: () => Promise<void> = async () => {};

const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const request = {
      path: new URL(req.url).pathname,
      headers: req.headers,
      body: req.method === "POST" ? ((await req.json()) as Json) : {},
    };
    seen.push(request);
    return answer(request);
  },
});
const LOCAL = `http://127.0.0.1:${provider.port}/local`;
const CLOUD = `http://127.0.0.1:${provider.port}/cloud`;

beforeAll(async () => {
  // Real provider names arrive at the stand-in, as /<host>/<path>
  script = `const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(String(input));
  return realFetch(url.hostname === "127.0.0.1" ? url : "http://127.0.0.1:${provider.port}/" + url.hostname + url.pathname, init);
};
${await bundleGateway()}`;
});
afterAll(() => provider.stop(true));
beforeEach(() => {
  seen = [];
});
afterEach(() => stopGateway());

async function startGateway(config: Partial<GatewayConfig> = {}, program = script, env: Record<string, string> = {}) {
  const port = 20000 + Math.floor(Math.random() * 9000);
  const scriptDir = await mkdtemp(path.join(os.tmpdir(), "stoa-gw-test-script-"));
  const scriptFile = path.join(scriptDir, "gateway.mjs");
  writeFileSync(scriptFile, program);
  const proc = Bun.spawn([process.execPath, scriptFile], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: { ...process.env, ...env },
  });
  const send = (msg: GatewayConfig | GatewayMessage) => {
    proc.stdin.write(`${JSON.stringify(msg)}\n`);
    proc.stdin.flush();
  };
  stopGateway = async () => {
    stopGateway = async () => {};
    proc.kill();
    await proc.exited;
    rmSync(scriptDir, { recursive: true, force: true });
  };
  send({
    dataDir: "",
    localUpstream: LOCAL,
    cloudUpstream: "",
    cloudApiKey: "",
    cloudModel: "cloud-model",
    authToken: TOKEN,
    companionToken: PHONE_TOKEN,
    e2eeKey: E2EE,
    pairPin: "",
    allowLan: false,
    keepAwake: false,
    relayOrigin: "",
    relaySecret: "",
    relayRoomId: "",
    desktopSecret: "",
    phoneScreenControl: false,
    ...config,
    port,
  });
  const reader = proc.stdout.getReader();
  let out = "";
  while (!out.includes("__stoa_ready")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`The gateway ended early: ${out}`);
    out += new TextDecoder().decode(value);
  }
  void (async () => {
    for (let read = await reader.read(); !read.done; read = await reader.read()) out += new TextDecoder().decode(read.value);
  })();
  /** What the gateway told the desktop app under this name. */
  const told = (name: string) =>
    out
      .split("\n")
      .filter((l) => l.includes(`"${name}"`) && l.endsWith("}"))
      .map((l) => JSON.parse(l) as Json);
  const base = `http://127.0.0.1:${port}`;
  const post = (route: string, body: Json, headers: Record<string, string> = {}) =>
    fetch(`${base}${route}`, {
      method: "POST",
      headers: { "x-api-key": TOKEN, ...headers },
      body: JSON.stringify(body),
    });
  return { base, post, send, told };
}

const PHONE = { Authorization: `Bearer ${PHONE_TOKEN}`, "X-Stoa-Client-Id": "phone-1" };
/** Sends commands as a phone on the same Wi-Fi does. */
async function phoneOf(base: string) {
  const status = (await (await fetch(`${base}/stoa/v1/status`, { headers: PHONE })).json()) as { version: string };
  const _epoch = status.version.slice(0, 13);
  return async (cmd: Json) => {
    const envelope = await encryptE2eeJson({ _epoch, ...cmd }, E2EE, "command");
    const res = await fetch(`${base}/stoa/v1/command`, { method: "POST", headers: PHONE, body: JSON.stringify(envelope) });
    return (await res.json()) as CommandAnswer;
  };
}

const cloud = (baseUrl = CLOUD): Partial<GatewayConfig> => ({ cloudUpstream: baseUrl, cloudApiKey: "cloud-key" });
const sse = (events: unknown[], end = "data: [DONE]\n\n") =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + end, {
    headers: { "Content-Type": "text/event-stream" },
  });
const delta = (d: Json) => ({ choices: [{ delta: d }] });
const finish = (reason: string) => ({ choices: [{ delta: {}, finish_reason: reason }] });
const reply = (message: Json, reason = "stop") => Response.json({ choices: [{ message, finish_reason: reason }] });
const hello = { model: "stoa-cloud", max_tokens: 50, messages: [{ role: "user", content: "hello" }] };
const TOOLS = [{ name: "read_file", input_schema: { type: "object" } }];

interface AnthropicEvent {
  type: string;
  index?: number;
  content_block?: { type: string; id: string; name: string };
  delta?: { partial_json?: string; stop_reason?: string };
}
const eventsOf = async (res: Response): Promise<AnthropicEvent[]> =>
  (await res.text())
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as AnthropicEvent);
const toolStartsOf = (events: AnthropicEvent[]) =>
  events.flatMap((e) => (e.content_block?.type === "tool_use" ? [e.content_block] : []));

describe("settings a model turns down", () => {
  const reasoningModel = ({ body }: Seen) => {
    if (body.max_tokens !== undefined) {
      return Response.json(
        { error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } },
        { status: 400 },
      );
    }
    if (body.temperature !== undefined) {
      return Response.json(
        { error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model." } },
        { status: 400 },
      );
    }
    return reply({ content: "ok" });
  };

  test("no temperature is made up for a client that sent none", async () => {
    answer = () => reply({ content: "ok" });
    const { post } = await startGateway(cloud());
    await post("/v1/messages", hello);
    expect(seen).toHaveLength(1);
    expect(seen[0].body).not.toHaveProperty("temperature");
  });

  for (const route of ["/v1/messages", "/v1/chat/completions"]) {
    test(`${route}: the request succeeds without them, and the next one leaves them out at once`, async () => {
      answer = reasoningModel;
      const { post } = await startGateway(cloud());
      const first = await post(route, { ...hello, temperature: 0.2 });
      expect(first.status).toBe(200);
      expect(seen.at(-1)?.body).toMatchObject({ max_completion_tokens: 50 });
      const before = seen.length;
      expect((await post(route, { ...hello, temperature: 0.2 })).status).toBe(200);
      expect(seen.length).toBe(before + 1);
    });
  }

  test("a client that already uses the newer name keeps its limit", async () => {
    answer = reasoningModel;
    const { post } = await startGateway(cloud());
    await post("/v1/chat/completions", hello);
    await post("/v1/chat/completions", { model: hello.model, messages: hello.messages, max_completion_tokens: 70 });
    expect(seen.at(-1)?.body.max_completion_tokens).toBe(70);
  });

  test("a temperature out of range stays the client's error", async () => {
    answer = ({ body }) =>
      body.temperature === 5
        ? Response.json(
            { error: { message: "Invalid 'temperature': decimal above maximum value. Expected a value <= 2." } },
            { status: 400 },
          )
        : reply({ content: "ok" });
    const { post } = await startGateway(cloud());
    const refused = await post("/v1/chat/completions", { ...hello, temperature: 5 });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("above maximum value");
    await post("/v1/chat/completions", { ...hello, temperature: 1 });
    expect(seen.at(-1)?.body.temperature).toBe(1);
  });

  const refuseWhile = (isRefused: (body: Json) => boolean, message: string) => {
    answer = ({ body }) =>
      isRefused(body) ? Response.json({ error: { message } }, { status: 400 }) : reply({ content: "ok" });
  };

  for (const message of [
    "Invalid temperature value, the valid range of temperature is [0, 2.0]",
    "temperature: Input should be less than or equal to 2",
    "`temperature` and `top_p` cannot both be specified for this model. Please use only one.",
  ]) {
    test(`not a reason to forget the temperature: ${message}`, async () => {
      refuseWhile((body) => body.temperature === 5, message);
      const { post } = await startGateway(cloud());
      expect((await post("/v1/chat/completions", { ...hello, temperature: 5 })).status).toBe(400);
      await post("/v1/chat/completions", { ...hello, temperature: 1 });
      expect(seen.map((r) => r.body.temperature)).toEqual([5, 1]);
    });
  }

  for (const message of [
    "invalid temperature: only 1 is allowed for this model",
    "`temperature` is deprecated for this model.",
  ]) {
    test(`a reason to leave the temperature out: ${message}`, async () => {
      refuseWhile((body) => body.temperature !== undefined, message);
      const { post } = await startGateway(cloud());
      expect((await post("/v1/chat/completions", { ...hello, temperature: 0.2 })).status).toBe(200);
    });
  }

  for (const message of [
    "max_tokens or max_completion_tokens is too large: 50. This model takes at most 40.",
    "max_tokens and max_completion_tokens cannot both be set",
  ]) {
    test(`not a reason to rename max_tokens: ${message}`, async () => {
      refuseWhile(() => true, message);
      const { post } = await startGateway(cloud());
      expect((await post("/v1/chat/completions", hello)).status).toBe(400);
      expect(seen).toHaveLength(1);
    });
  }
});

describe("what a provider wants back with its tool calls", () => {
  const DEEPSEEK = "https://api.deepseek.com";
  const nextTurn = (ids: string[], extra: Json = {}) => ({
    ...hello,
    tools: TOOLS,
    messages: [
      { role: "user", content: "read" },
      { role: "assistant", content: ids.map((id) => ({ type: "tool_use", id, name: "read_file", input: {} })) },
      { role: "user", content: ids.map((id) => ({ type: "tool_result", tool_use_id: id, content: "text" })) },
    ],
    ...extra,
  });
  interface SentMessage {
    role: string;
    reasoning_content?: string;
    reasoning_details?: Json[];
    tool_call_id?: string;
    tool_calls?: Array<{ id: string; extra_content?: unknown }>;
  }
  const lastSent = () => seen.at(-1)?.body.messages as SentMessage[];

  test("DeepSeek gets the reasoning of a streamed tool call back, with secrets masked", async () => {
    const secret = `sk-${"a1B2".repeat(12)}`;
    answer = () =>
      sse([
        delta({ reasoning_content: "The key is " }),
        delta({ reasoning_content: secret }),
        delta({ tool_calls: [{ index: 0, id: "up-1", function: { name: "read_file", arguments: "{}" } }] }),
        finish("tool_calls"),
      ]);
    const { post } = await startGateway(cloud(DEEPSEEK));
    const [call] = toolStartsOf(await eventsOf(await post("/v1/messages", { ...hello, tools: TOOLS, stream: true })));
    answer = () => reply({ content: "done" });
    await post("/v1/messages", nextTurn([call.id]));
    const [, assistant, tool] = lastSent();
    expect(assistant.reasoning_content).toStartWith("The key is ");
    expect(assistant.reasoning_content).not.toContain(secret);
    expect(assistant.tool_calls?.[0].id).toBe("up-1");
    expect(tool.tool_call_id).toBe("up-1");
  });

  test("DeepSeek gets an empty reasoning for a call the gateway does not know", async () => {
    answer = () => reply({ content: "done" });
    const { post } = await startGateway(cloud(DEEPSEEK));
    await post("/v1/messages", nextTurn(["call_from_before_a_restart"]));
    expect(lastSent()[1].reasoning_content).toBe("");
    expect(lastSent()[2].tool_call_id).toBe("call_from_before_a_restart");
  });

  test("other providers get no reasoning field for an unknown call", async () => {
    answer = () => reply({ content: "done" });
    const { post } = await startGateway(cloud());
    await post("/v1/messages", nextTurn(["unknown"]));
    expect(lastSent()[1]).not.toHaveProperty("reasoning_content");
  });

  test("Gemini gets the signature of each call back, streamed or not", async () => {
    const calls = ["a", "b"].map((s, index) => ({
      index,
      function: { name: "read_file", arguments: "{}" },
      extra_content: { google: { thought_signature: `signature-${s}` } },
    }));
    const { post } = await startGateway(cloud());
    for (const stream of [true, false]) {
      answer = () =>
        stream ? sse([delta({ tool_calls: calls }), finish("tool_calls")]) : reply({ tool_calls: calls }, "tool_calls");
      const res = await post("/v1/messages", { ...hello, tools: TOOLS, stream });
      const ids = stream
        ? toolStartsOf(await eventsOf(res)).map((c) => c.id)
        : ((await res.json()) as { content: Array<{ id: string }> }).content.map((c) => c.id);
      expect(new Set(ids).size).toBe(2);
      answer = () => reply({ content: "done" });
      await post("/v1/messages", nextTurn(ids));
      expect(lastSent()[1].tool_calls?.map((c) => c.extra_content)).toEqual(calls.map((c) => c.extra_content));
    }
  });

  test("OpenRouter gets its reasoning blocks back in one piece", async () => {
    const piece = (text: string) => delta({ reasoning_details: [{ type: "reasoning.text", index: 0, text }] });
    answer = () =>
      sse([
        piece("one "),
        piece("two"),
        delta({ tool_calls: [{ index: 0, id: "x", function: { name: "read_file", arguments: "{}" } }] }),
        finish("tool_calls"),
      ]);
    const { post } = await startGateway(cloud());
    const [call] = toolStartsOf(await eventsOf(await post("/v1/messages", { ...hello, tools: TOOLS, stream: true })));
    answer = () => reply({ content: "done" });
    await post("/v1/messages", nextTurn([call.id]));
    expect(lastSent()[1].reasoning_details).toEqual([{ type: "reasoning.text", index: 0, text: "one two" }]);
  });

  test("two conversations whose provider repeats its ids keep their own reasoning", async () => {
    const { post } = await startGateway(cloud(DEEPSEEK));
    const ids: string[] = [];
    for (const reasoning_content of ["first", "second"]) {
      const tool_calls = [{ id: "call_0", function: { name: "read_file", arguments: "{}" } }];
      answer = () => reply({ reasoning_content, tool_calls }, "tool_calls");
      const res = await post("/v1/messages", { ...hello, tools: TOOLS });
      ids.push(((await res.json()) as { content: Array<{ id: string }> }).content[0].id);
    }
    answer = () => reply({ content: "done" });
    await post("/v1/messages", nextTurn([ids[0]]));
    expect(lastSent()[1].reasoning_content).toBe("first");
  });

  const callWithId = async (post: Awaited<ReturnType<typeof startGateway>>["post"], id: string, history: Json = {}) => {
    const tool_calls = [{ id, function: { name: "read_file", arguments: "{}" } }];
    answer = () => reply({ tool_calls }, "tool_calls");
    const res = await post("/v1/messages", { ...hello, tools: TOOLS, ...history });
    answer = () => reply({ content: "done" });
    return ((await res.json()) as { content: Array<{ id: string }> }).content[0].id;
  };
  const MISTRAL = "https://api.mistral.ai";

  test("a provider's own id is kept, so it still fits after the gateway restarted", async () => {
    const { post } = await startGateway(cloud(MISTRAL));
    expect(await callWithId(post, "aB3dE6gH9")).toBe("aB3dE6gH9");
  });

  test("an id that already names another call, or that Anthropic clients cannot use, is replaced", async () => {
    const { post } = await startGateway(cloud());
    const first = await callWithId(post, "same-id-every-time");
    const second = await callWithId(post, "same-id-every-time");
    const inHistory = await callWithId(post, "id-from-before", nextTurn(["id-from-before"]));
    const odd = await callWithId(post, "functions.read_file:0");
    expect(new Set([first, second, inHistory, odd, "id-from-before"]).size).toBe(5);
    for (const id of [second, inHistory, odd]) expect(id).toMatch(/^[a-zA-Z0-9_-]{1,40}$/);
    await post("/v1/messages", nextTurn([odd]));
    expect(lastSent()[1].tool_calls?.[0].id).toBe("functions.read_file:0");
  });

  test("Mistral gets nine letters and digits for a call the gateway does not know", async () => {
    answer = () => reply({ content: "done" });
    const { post } = await startGateway(cloud(MISTRAL));
    await post("/v1/messages", nextTurn(["toolu_01AbCdEfGhIjKlMn", "call_0123456789"]));
    const [, assistant, ...tools] = lastSent();
    const ids = assistant.tool_calls?.map((c) => c.id) ?? [];
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z0-9]{9}$/);
    expect(new Set(ids).size).toBe(2);
    expect(tools.map((t) => t.tool_call_id)).toEqual(ids);
  });

  test("an empty id from the provider is not sent back to it", async () => {
    const { post } = await startGateway(cloud());
    const id = await callWithId(post, "");
    await post("/v1/messages", nextTurn([id]));
    expect(lastSent()[1].tool_calls?.[0].id).toBe(id);
    expect(lastSent()[2].tool_call_id).toBe(id);
  });

  test("only so much is kept: the oldest reasoning goes first", async () => {
    const { post } = await startGateway(cloud(DEEPSEEK));
    const ids: string[] = [];
    const tool_calls = [{ id: "c", function: { name: "read_file", arguments: "{}" } }];
    answer = () => reply({ reasoning_content: "long ".repeat(2_000_000), tool_calls }, "tool_calls");
    for (let i = 0; i < 4; i++) {
      const res = await post("/v1/messages", { ...hello, tools: TOOLS });
      ids.push(((await res.json()) as { content: Array<{ id: string }> }).content[0].id);
    }
    answer = () => reply({ content: "done" });
    await post("/v1/messages", nextTurn([ids[0]]));
    expect(lastSent()[1].reasoning_content).toBe("");
    await post("/v1/messages", nextTurn([ids[3]]));
    expect(lastSent()[1].reasoning_content).toHaveLength(10_000_000);
  });

  test("the reasoning of one provider is not sent to another", async () => {
    const tool_calls = [{ id: "c", function: { name: "read_file", arguments: "{}" } }];
    answer = () => reply({ reasoning_content: "private", tool_calls }, "tool_calls");
    const { post, send } = await startGateway(cloud(DEEPSEEK));
    const res = await post("/v1/messages", { ...hello, tools: TOOLS });
    const [{ id }] = ((await res.json()) as { content: Array<{ id: string }> }).content;
    send({ type: "router_config", cloudUpstream: CLOUD });
    await Bun.sleep(50);
    answer = () => reply({ content: "done" });
    await post("/v1/messages", nextTurn([id]));
    expect(seen.at(-1)?.path).toStartWith("/cloud");
    expect(JSON.stringify(lastSent())).not.toContain("private");
  });
});

describe("translated streams", () => {
  const stream = async (response: () => Response) => {
    answer = response;
    const { post } = await startGateway(cloud());
    return eventsOf(await post("/v1/messages", { ...hello, tools: TOOLS, stream: true }));
  };
  const call = (d: Json) => delta({ tool_calls: [d] });

  test("one that stops midway is an error", async () => {
    const events = await stream(() =>
      sse([call({ index: 0, id: "x", function: { name: "read_file", arguments: '{"pa' } })], ""),
    );
    expect(events.at(-1)?.type).toBe("error");
    expect(events.some((e) => e.type === "message_stop" || e.type === "message_delta")).toBe(false);
  });

  test("[DONE] without a finish_reason is complete", async () => {
    const events = await stream(() => sse([delta({ content: "hi" })]));
    expect(events.at(-1)?.type).toBe("message_stop");
    expect(events.at(-2)?.delta?.stop_reason).toBe("end_turn");
  });

  test("a finish_reason without [DONE] is complete", async () => {
    const events = await stream(() => sse([delta({ content: "hi" }), finish("stop")], ""));
    expect(events.at(-1)?.type).toBe("message_stop");
  });

  test("parallel calls without an index stay apart", async () => {
    const events = await stream(() =>
      sse([
        call({ id: "a", function: { name: "read_file", arguments: '{"path":' } }),
        call({ function: { arguments: '"a"}' } }),
        call({ id: "b", function: { name: "write_file", arguments: '{"path":' } }),
        call({ id: "b", function: { arguments: '"b"}' } }),
        finish("tool_calls"),
      ]),
    );
    expect(toolStartsOf(events).map((c) => c.name)).toEqual(["read_file", "write_file"]);
    const argsOf = (index: number) =>
      events.map((e) => (e.index === index ? (e.delta?.partial_json ?? "") : "")).join("");
    expect([argsOf(0), argsOf(1)]).toEqual(['{"path":"a"}', '{"path":"b"}']);
  });

  test("a piece without index and id continues the call before it", async () => {
    const events = await stream(() =>
      sse([
        call({ index: 0, id: "a", function: { name: "read_file", arguments: '{"path"' } }),
        call({ function: { arguments: ':"a"}' } }),
        finish("tool_calls"),
      ]),
    );
    expect(toolStartsOf(events).map((c) => c.name)).toEqual(["read_file"]);
    expect(events.map((e) => e.delta?.partial_json ?? "").join("")).toBe('{"path":"a"}');
  });

  test("parallel calls that all have index 0 stay apart, whatever id their later pieces have", async () => {
    const events = await stream(() =>
      sse([
        call({ index: 0, id: "a", function: { name: "read_file", arguments: '{"path"' } }),
        call({ index: 0, id: "", function: { name: "", arguments: ":" } }),
        call({ index: 0, id: "a", function: { name: "read_file", arguments: '"a"}' } }),
        call({ index: 0, id: "b", function: { name: "write_file", arguments: '{"path":' } }),
        call({ index: 0, function: { arguments: '"b"}' } }),
        finish("tool_calls"),
      ]),
    );
    expect(toolStartsOf(events).map((c) => c.name)).toEqual(["read_file", "write_file"]);
    const argsOf = (index: number) =>
      events.map((e) => (e.index === index ? (e.delta?.partial_json ?? "") : "")).join("");
    expect([argsOf(0), argsOf(1)]).toEqual(['{"path":"a"}', '{"path":"b"}']);
  });
});

describe("/v1/messages/count_tokens", () => {
  const ANTHROPIC = "https://api.anthropic.com";
  const secret = `sk-${"a1B2".repeat(12)}`;
  const body = { model: "claude-x", messages: [{ role: "user", content: `count this ${secret}` }] };

  test("Anthropic counts, with the headers and the masking of a message", async () => {
    answer = () => Response.json({ input_tokens: 42 });
    const { post } = await startGateway(cloud(ANTHROPIC));
    const res = await post("/v1/messages/count_tokens?beta=true", body, { "anthropic-beta": "some-beta" });
    expect(await res.json()).toEqual({ input_tokens: 42 });
    expect(seen.map((r) => r.path)).toEqual(["/api.anthropic.com/v1/messages/count_tokens"]);
    expect(seen[0].headers.get("x-api-key")).toBe("cloud-key");
    expect(seen[0].headers.get("anthropic-version")).toBe("2023-06-01");
    expect(seen[0].headers.get("anthropic-beta")).toBe("some-beta");
    expect(JSON.stringify(seen[0].body)).toContain("count this");
    expect(JSON.stringify(seen[0].body)).not.toContain(secret);
  });

  test("any other provider: a local guess that grows with the text and asks nobody", async () => {
    const { post } = await startGateway(cloud());
    const count = async (request: Json) => {
      const res = await post("/v1/messages/count_tokens", request);
      expect(res.status).toBe(200);
      return ((await res.json()) as { input_tokens: number }).input_tokens;
    };
    const text = "plain words ".repeat(1000);
    const messages = [{ role: "user", content: [{ type: "text", text }] }];
    const plain = await count({ ...hello, messages });
    expect(plain).toBeGreaterThan(1500);
    expect(plain).toBeLessThan(6000);
    expect(await count({ ...hello, messages, tools: TOOLS, system: text })).toBeGreaterThan(plain * 1.9);
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(500_000) } };
    expect(await count({ ...hello, messages: [{ role: "user", content: [image] }] })).toBeLessThan(5000);
    expect(seen).toEqual([]);
  });

  test("a request for the local model is not sent to Anthropic to be counted", async () => {
    const { post } = await startGateway(cloud(ANTHROPIC));
    expect((await post("/v1/messages/count_tokens", { ...body, model: "stoa-local" })).status).toBe(200);
    expect(seen).toEqual([]);
  });

  test("other paths below /v1/messages do not exist", async () => {
    const { post } = await startGateway(cloud());
    for (const route of ["/v1/messages/batches", "/v1/messages/count_tokens/x"]) {
      expect((await post(route, body)).status).toBe(404);
    }
    expect(seen).toEqual([]);
  });
});

describe("a long prompt while Anthropic is the only cloud provider", () => {
  const long = { messages: [{ role: "user", content: "word ".repeat(2000) }] };

  for (const [name, choice] of [
    ["stoa/auto", { model: "stoa/auto" }],
    ["a request without a model", {}],
  ] as const) {
    test(`${name} uses the local model`, async () => {
      answer = () => reply({ content: "local" });
      const { post } = await startGateway(cloud("https://api.anthropic.com"));
      const res = await post("/v1/chat/completions", { ...choice, ...long });
      expect(res.status).toBe(200);
      expect(res.headers.get("x-stoa-route")).toBe("local");
      expect(seen.map((r) => r.path)).toEqual(["/local/v1/chat/completions"]);
    });
  }

  test("a chosen cloud model does not fall back to the local one", async () => {
    const { post } = await startGateway(cloud("https://api.anthropic.com"));
    for (const model of ["stoa-cloud", "stoa/code", "gpt-6.2-sol"]) {
      expect((await post("/v1/chat/completions", { model, ...long })).status).toBe(400);
    }
    for (const choice of [{ model: "stoa/auto" }, {}]) {
      const forced = await post("/v1/chat/completions", { ...choice, ...long }, { "x-stoa-route": "cloud" });
      expect(forced.status).toBe(400);
    }
    expect(seen).toEqual([]);
  });
});

describe("prompts from a phone", () => {
  async function pair() {
    const gateway = await startGateway({ allowLan: true });
    const prompts = async () => {
      await Bun.sleep(50);
      return gateway.told("__stoa_remote");
    };
    return { ...gateway, command: await phoneOf(gateway.base), prompts };
  }
  const png = (size = 8) => ({ id: "i", name: "a.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${"A".repeat(size)}` });

  test("one sent again under its id runs once; others run each time", async () => {
    const { command, prompts } = await pair();
    const prompt = { type: "prompt", text: "hi", requestId: "r1" };
    for (let i = 0; i < 3; i++) expect((await command(prompt)).ok).toBe(true);
    await command({ ...prompt, requestId: "r2" });
    for (let i = 0; i < 2; i++) await command({ type: "prompt", text: "old phone" });
    expect((await prompts()).map((p) => p.text)).toEqual(["hi", "hi", "old phone", "old phone"]);
    // The desktop app checks it too, for when this gateway was restarted in between
    expect((await prompts()).map((p) => p.requestId)).toEqual(["r1", "r2", undefined, undefined]);
  });

  test("a refused one is not remembered as one that ran", async () => {
    const { command, prompts } = await pair();
    expect((await command({ type: "prompt", text: "a".repeat(32_001), requestId: "r1" })).code).toBe("too_long");
    expect((await command({ type: "prompt", text: "short", requestId: "r1" })).ok).toBe(true);
    expect((await prompts()).map((p) => p.text)).toEqual(["short"]);
  });

  test("text over the limit is refused, not cut", async () => {
    const { command, prompts } = await pair();
    expect((await command({ type: "prompt", text: "a".repeat(32_000) })).ok).toBe(true);
    expect((await command({ type: "answer", questionId: "q", text: "a".repeat(8000) })).ok).toBe(true);
    expect((await command({ type: "answer", questionId: "q", text: "a".repeat(8001) })).code).toBe("too_long");
    expect((await prompts()).map((p) => String(p.text).length)).toEqual([32_000, 8000]);
  });

  test("images are taken all together or not at all", async () => {
    const { command, prompts } = await pair();
    const send = (images: unknown[]) => command({ type: "prompt", text: "look", images });
    expect((await send(Array(5).fill(png()))).code).toBe("too_many_images");
    expect((await send([png(), { ...png(), mimeType: "image/heic" }])).code).toBe("image_type");
    expect((await send([png(), { ...png(), dataUrl: "file:///etc/hosts" }])).code).toBe("image_type");
    expect((await send([png(), png(2 * 1024 * 1024)])).code).toBe("images_too_large");
    expect((await send([png(), null])).ok).toBe(false);
    expect((await send(Array(4).fill(png()))).ok).toBe(true);
    expect((await prompts()).map((p) => (p.images as unknown[]).length)).toEqual([4]);
  });

  test("read-only that was set at the computer is not lifted by a phone", async () => {
    const { command, prompts, send } = await pair();
    const setTo = (mode: string) => command({ type: "set_permission", mode });
    send({ type: "state", snapshot: { sessions: [], permissionLocked: true } } as unknown as GatewayMessage);
    await Bun.sleep(50);
    expect((await setTo("ask")).code).toBe("permission_locked");
    expect((await setTo("readonly")).ok).toBe(true);
    send({ type: "state", snapshot: { sessions: [] } } as unknown as GatewayMessage);
    await Bun.sleep(50);
    expect((await setTo("ask")).ok).toBe(true);
    expect((await prompts()).map((p) => p.mode)).toEqual(["readonly", "ask"]);
  });

  test("what changes the computer's files is checked, and refused while it may only look", async () => {
    const { command, prompts, send } = await pair();
    const reply = { sessionId: "s", messageId: "m" };
    const commit = { type: "commit_work", ...reply, message: "fix", branch: "main", opensPr: true };
    const all = [{ type: "undo_work", ...reply, path: "a.ts" }, commit, { type: "merge_copy", sessionId: "s" }, { type: "discard_copy", sessionId: "s" }];
    for (const cmd of all) expect((await command(cmd)).ok).toBe(true);
    expect((await prompts()).map((p) => p.__stoa_remote)).toEqual(all.map((c) => c.type));
    expect((await command({ ...commit, message: "a".repeat(4001) })).code).toBe("too_long");
    for (const bad of [{ ...commit, branch: "" }, { ...commit, message: " " }, { type: "undo_work", sessionId: "s" }, { type: "undo_work", ...reply, path: 1 }]) {
      expect((await command(bad)).ok).toBe(false);
    }
    send({ type: "state", snapshot: { sessions: [], permissionLocked: true } } as unknown as GatewayMessage);
    await Bun.sleep(50);
    for (const cmd of all) expect((await command(cmd)).code).toBe("permission_locked");
    expect((await prompts()).length).toBe(all.length);
  });

  test("a prompt names only a folder the computer offers", async () => {
    const { command, prompts, send } = await pair();
    const prompt = (folder: unknown) => command({ type: "prompt", text: "hi", sessionId: "s", folder });
    expect((await prompt("/work")).code).toBe("not_offered");
    send({ type: "state", snapshot: { sessions: [], folders: ["/work"] } } as unknown as GatewayMessage);
    await Bun.sleep(50);
    expect((await prompt("/work")).ok).toBe(true);
    expect((await prompt("/etc")).code).toBe("not_offered");
    expect((await prompts()).map((p) => p.folder)).toEqual(["/work"]);
  });

  test("a local model that is gone is refused", async () => {
    const { command, prompts, send } = await pair();
    const model = { id: "local:here", label: "Here", provider: "Local", kind: "local", active: false };
    const cloud = { id: "cloud:openai:gpt", label: "GPT", provider: "OpenAI", kind: "cloud", active: false };
    send({ type: "state", snapshot: { sessions: [], availableModels: [model, cloud] } } as unknown as GatewayMessage);
    await Bun.sleep(50);
    for (const modelId of ["local:gone", "cloud:openai:gone", "nonsense"]) {
      expect((await command({ type: "select_model", modelId })).code).toBe("model_gone");
    }
    for (const modelId of ["local:here", "cloud:openai:gpt"]) {
      expect((await command({ type: "select_model", modelId })).ok).toBe(true);
    }
    expect((await prompts()).map((p) => p.modelId)).toEqual(["local:here", "cloud:openai:gpt"]);
  });
});

test("the desktop learns when its Wi-Fi address changes, and only then", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "stoa-net-test-"));
  const file = path.join(dir, "address");
  await writeFile(file, "192.168.1.5");
  try {
    const { base, told } = await startGateway(
      { allowLan: true },
      `import testOs from "node:os";
import { readFileSync as readAddress } from "node:fs";
testOs.networkInterfaces = () => {
  const address = readAddress(${JSON.stringify(file)}, "utf8");
  return address ? { en0: [{ family: "IPv4", internal: false, address }] } : {};
};
const realInterval = globalThis.setInterval;
globalThis.setInterval = (work, ms) => realInterval(work, ms / 1000);
${script}`,
    );
    const addresses = () => told("__stoa_lan").map((e) => e.__stoa_lan);
    await Bun.sleep(150);
    expect(addresses()).toEqual(["192.168.1.5"]);
    await writeFile(file, "10.0.0.7");
    await Bun.sleep(150);
    expect(addresses()).toEqual(["192.168.1.5", "10.0.0.7"]);
    expect((await (await fetch(`${base}/stoa/v1/status`, { headers: PHONE })).json()) as Json).toMatchObject({ lanIp: "10.0.0.7" });
    await writeFile(file, "");
    await Bun.sleep(150);
    expect(addresses().slice(2)).toEqual([""]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("remote screen through Screen Sharing", () => {
  const LOGIN_FAILED = "macOS Screen Sharing login failed";
  let dir = "";
  let logins = 0;
  let securityTypes = [2];
  /** What the stand-in answers to a password, and after how long. */
  let login = { isAccepted: false, delayMs: 0 };
  let bytesAfterLogin = 0;
  let screenSharing: net.Server;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "stoa-screen-test-"));
    logins = 0;
    securityTypes = [2];
    login = { isAccepted: false, delayMs: 0 };
    bytesAfterLogin = 0;
    screenSharing = net.createServer((sock) => {
      let step = 0;
      sock.on("error", () => {});
      sock.write("RFB 003.008\n");
      sock.on("data", (data) => {
        step += 1;
        if (step === 1) sock.write(Buffer.from([securityTypes.length, ...securityTypes]));
        else if (step === 2) sock.write(Buffer.alloc(16, 7));
        else if (step === 3) {
          logins += 1;
          setTimeout(() => {
            if (login.isAccepted) sock.write(Buffer.alloc(4));
            else sock.end(Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]));
          }, login.delayMs);
        } else if (step === 4) {
          const init = Buffer.alloc(24);
          init.writeUInt16BE(4, 0);
          init.writeUInt16BE(2, 2);
          sock.write(init);
        } else bytesAfterLogin += data.length;
      });
    });
    await new Promise<void>((resolve) => screenSharing.listen(0, "127.0.0.1", resolve));
  });
  afterEach(async () => {
    screenSharing.close();
    await rm(dir, { recursive: true, force: true });
  });

  type Session = "locked" | "unlocked" | "unknown";
  const setSession = (session: Session) =>
    writeFile(
      path.join(dir, "session.json"),
      session === "unknown"
        ? "{}"
        : JSON.stringify({
            kCGSSessionOnConsoleKey: true,
            ...(session === "locked" ? { CGSSessionScreenIsLocked: true } : {}),
          }),
    );

  async function startMac(
    session: Session,
    permissionMode = "ask",
    { phoneScreenControl = true, rfbPassword = "outdated" }: Partial<GatewayConfig> = {},
  ) {
    await setSession(session);
    await setClipboard("");
    const fakes = `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
Object.defineProperty(globalThis.process, "platform", { value: "darwin" });
const CLIPBOARD = ${JSON.stringify(path.join(dir, "clipboard"))};
const spawnChild = (program) => {
  const child = new EventEmitter();
  if (program.endsWith("pbcopy")) {
    child.stdin = { end: (text) => { writeFileSync(CLIPBOARD, text); setTimeout(() => child.emit("close", 0), 0); } };
  }
  return child;
};
const execFileSync = (_program, _args, { input }) => writeFileSync(CLIPBOARD, input);
const execFile = (program, args, _options, done) => {
  const code = args.join(" ");
  let stdout = "{}";
  if (program.endsWith("pbpaste")) stdout = readFileSync(CLIPBOARD, "utf8");
  if (program.endsWith("netstat")) stdout = "tcp4 0 0 *.5900 *.* LISTEN 0 0 131072 131072 launchd:1 00180\\n";
  if (program.endsWith("ps")) stdout = "    1     0 /sbin/launchd\\n";
  if (code.includes("key code 9 ")) appendFileSync(${JSON.stringify(path.join(dir, "pasted.log"))}, readFileSync(CLIPBOARD, "utf8") + "\\n");
  if (code.includes("CGSessionCopyCurrentDictionary")) appendFileSync(${JSON.stringify(path.join(dir, "lock-checks.log"))}, "check\\n");
  if (program.endsWith("screencapture")) writeFileSync(args.at(-1), Buffer.alloc(30000, 9));
  else if (code.includes("CGSessionCopyCurrentDictionary")) stdout = readFileSync(${JSON.stringify(path.join(dir, "session.json"))}, "utf8");
  else if (code.includes("CGEventPost") || code.includes("key code")) appendFileSync(${JSON.stringify(path.join(dir, "input.log"))}, "input\\n");
  setTimeout(() => done(null, { stdout, stderr: "" }), code.includes("CGEventPost") ? 300 : 0);
};`;
    const { port } = screenSharing.address() as net.AddressInfo;
    const program = script
      .replace('import { execFile, execFileSync, spawn as spawnChild } from "node:child_process";', () => fakes)
      .replace("new LocalRfbClient(5900)", `new LocalRfbClient(${port})`);
    if (!program.includes("appendFileSync(") || program.includes("LocalRfbClient(5900)")) {
      throw new Error("The stand-ins for the Mac are not in place");
    }
    const { base, send } = await startGateway(
      { dataDir: dir, allowLan: true, phoneScreenControl, rfbUsername: "user", rfbPassword },
      program,
    );
    const setMode = (mode: string) =>
      send({ type: "state", snapshot: { sessions: [], permissionMode: mode } } as unknown as GatewayMessage);
    setMode(permissionMode);
    const command = await phoneOf(base);
    const input = (cmd: Json = { action: "click", x: 0.5, y: 0.5 }) => command({ type: "screen_input", ...cmd });
    const frame = async () => {
      const res = await fetch(`${base}/stoa/v1/screen/frame`, { headers: PHONE });
      return decryptE2eeJson<{ dataUrl: string; error?: string }>((await res.json()) as Json, E2EE, "screen_frame");
    };
    return { input, frame, send, setMode };
  }
  const linesOf = async (file: string) =>
    (await readFile(path.join(dir, file), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const inputsMade = async () => (await linesOf("input.log")).length;
  const clipboard = () => readFile(path.join(dir, "clipboard"), "utf8");
  const setClipboard = (text: string) => writeFile(path.join(dir, "clipboard"), text);

  test("without a saved login nothing is typed unless the Mac is known to be unlocked", async () => {
    const mac = await startMac("locked", "ask", { rfbPassword: "" });
    await setClipboard("earlier");
    for (const session of ["locked", "unknown"] as const) {
      await setSession(session);
      expect((await mac.input({ action: "type", text: "password" })).code).toBe("locked");
      expect((await mac.input({ action: "key", key: "Enter" })).code).toBe("locked");
    }
    expect(await inputsMade()).toBe(0);
    expect(await clipboard()).toBe("earlier");
  });

  test("typed text is pasted and does not stay on the clipboard", async () => {
    const mac = await startMac("unlocked", "ask", { rfbPassword: "" });
    for (const before of ["earlier", ""]) {
      await setClipboard(before);
      expect((await mac.input({ action: "type", text: "password" })).ok).toBe(true);
      expect(await clipboard()).toBe(before);
    }
    const typing = mac.input({ action: "type", text: "password" });
    while ((await linesOf("pasted.log")).length < 3) await Bun.sleep(5);
    await setClipboard("copied meanwhile");
    await typing;
    expect(await clipboard()).toBe("copied meanwhile");
    expect(await linesOf("pasted.log")).toEqual(["password", "password", "password"]);
    expect((await mac.input({ action: "type", text: "a".repeat(2001) })).code).toBe("too_long");
    expect((await linesOf("pasted.log")).length).toBe(3);
  });

  test("keys in a row ask macOS once whether it is locked, and text asks every time", async () => {
    const mac = await startMac("unlocked", "ask", { rfbPassword: "" });
    for (let i = 0; i < 5; i++) expect((await mac.input({ action: "key", key: "a" })).ok).toBe(true);
    expect((await linesOf("lock-checks.log")).length).toBe(1);
    await setSession("locked");
    expect((await mac.input({ action: "type", text: "password" })).code).toBe("locked");
    // And what the text found out counts for the keys after it
    expect((await mac.input({ action: "key", key: "Enter" })).code).toBe("locked");
  });

  test("unlocked: the screen is shown and clicked without Screen Sharing, after one login", async () => {
    const mac = await startMac("unlocked");
    for (let i = 0; i < 3; i++) expect((await mac.frame())?.dataUrl).toStartWith("data:image/jpeg");
    expect((await mac.input()).ok).toBe(true);
    expect(await inputsMade()).toBe(1);
    expect(logins).toBe(1);
  });

  test("locked: both report the failed login, and nothing is typed or tried again", async () => {
    const mac = await startMac("locked");
    for (let i = 0; i < 2; i++) expect((await mac.frame())?.error).toContain(LOGIN_FAILED);
    expect((await mac.input({ action: "type", text: "password" })).error).toContain(LOGIN_FAILED);
    expect(await inputsMade()).toBe(0);
    expect(logins).toBe(1);
  });

  test("no input while macOS does not say whether it is locked", async () => {
    const mac = await startMac("unknown");
    expect((await mac.input()).error).toContain(LOGIN_FAILED);
    expect(await inputsMade()).toBe(0);
  });

  test("saving the login again, even the same one, allows one more attempt", async () => {
    const mac = await startMac("unlocked");
    await mac.frame();
    for (const [password, attempts] of [["outdated", 2], ["another", 3]] as const) {
      mac.send({ type: "rfb_credentials", username: "user", password });
      await Bun.sleep(50);
      for (let i = 0; i < 2; i++) await mac.frame();
      await mac.input();
      expect(logins).toBe(attempts);
    }
  });

  test("turning the screen off and on again is no new attempt", async () => {
    const mac = await startMac("unlocked");
    await mac.frame();
    for (const enabled of [false, true]) mac.send({ type: "screen_access", enabled });
    await Bun.sleep(50);
    expect((await mac.frame())?.dataUrl).toStartWith("data:image/jpeg");
    expect(logins).toBe(1);
  });

  test("text is not typed when read-only mode starts during the login", async () => {
    login = { isAccepted: true, delayMs: 300 };
    const mac = await startMac("unlocked");
    const typing = mac.input({ action: "type", text: "secret" });
    await Bun.sleep(150);
    mac.setMode("readonly");
    expect((await typing).code).toBe("read_only");
    await Bun.sleep(50);
    const setupBytes = bytesAfterLogin;
    expect(logins).toBe(1);
    // The same connection takes input as soon as it is allowed again
    mac.setMode("ask");
    await Bun.sleep(50);
    expect((await mac.input({ action: "type", text: "ab" })).ok).toBe(true);
    await Bun.sleep(50);
    // SetPixelFormat (20) and SetEncodings (16), then four key events of 8 bytes
    expect([setupBytes, bytesAfterLogin]).toEqual([36, 68]);
  });

  test("nothing is clicked another way when read-only mode starts during a login that fails", async () => {
    login = { isAccepted: false, delayMs: 300 };
    const mac = await startMac("unlocked");
    const click = mac.input();
    await Bun.sleep(150);
    mac.setMode("readonly");
    expect((await click).code).toBe("read_only");
    expect(await inputsMade()).toBe(0);
  });

  test("a click that waited behind another one is refused when read-only mode started meanwhile", async () => {
    const mac = await startMac("unlocked", "ask", { rfbPassword: "" });
    const first = mac.input();
    await Bun.sleep(50);
    const second = mac.input();
    await Bun.sleep(100);
    mac.setMode("readonly");
    expect((await first).ok).toBe(true);
    expect((await second).code).toBe("read_only");
    expect(await inputsMade()).toBe(1);
  });

  test("a server without a known login method is not reported as a wrong password", async () => {
    securityTypes = [99];
    const mac = await startMac("locked");
    const { error } = await mac.input();
    expect(error).toContain("Mac is locked");
    expect(error).not.toContain(LOGIN_FAILED);
    await setSession("unknown");
    expect((await mac.input()).error).toContain("Cannot tell whether the Mac is locked");
    expect(await inputsMade()).toBe(0);
    await setSession("unlocked");
    expect((await mac.input()).ok).toBe(true);
  });

  test("read-only mode and a screen that is off still refuse", async () => {
    const readOnly = await startMac("unlocked", "readonly");
    expect((await readOnly.input()).code).toBe("read_only");
    await stopGateway();
    const off = await startMac("unlocked", "ask", { phoneScreenControl: false });
    expect((await off.input()).code).toBe("screen_off");
    expect(await inputsMade()).toBe(0);
    expect(logins).toBe(0);
  });
});

test("a phone on the same Wi-Fi gets only what it does not have yet", async () => {
  const { base, send } = await startGateway({ allowLan: true });
  let rev = 0;
  let shown = "";
  const show = async (content: string, title = "T") => {
    if (title !== shown) rev++;
    shown = title;
    const snapshot = { sessionsRev: `v${rev}`, sessions: [{ id: "a", title }], streamingOverlay: { msgId: "m", content, reasoning: "" } };
    send({ type: "state", snapshot } as unknown as GatewayMessage);
    await Bun.sleep(50);
  };
  const read = async (has?: string) => {
    const headers = { ...PHONE, ...(has === undefined ? {} : { "X-Stoa-Has": has }) };
    const { state } = (await (await fetch(`${base}/stoa/v1/status`, { headers })).json()) as { state: E2eeEnvelope };
    return (await decryptE2eeJson(state, E2EE, "state")) as unknown as RemoteDesktopSnapshot;
  };
  await show("Hello");
  const first = await read("");
  const { run } = first.streamingOverlay ?? {};
  await show("Hello world");
  const next = await read(`${first.sessionsRev} ${run} 5 0`);
  expect(next.sessions).toBeUndefined();
  expect(next.streamingOverlay).toEqual({ msgId: "m", content: " world", reasoning: "", run, after: { content: 5, reasoning: 0 } });
  // Older phones do not say what they have
  const old = await read();
  expect([old.sessions?.length, old.streamingOverlay?.content]).toEqual([1, "Hello world"]);
  await show("Another", "Renamed");
  const other = await read(`${first.sessionsRev} ${run} 11 0`);
  expect([other.sessions?.length, other.streamingOverlay?.content]).toEqual([1, "Another"]);
});

/** The relay as the gateway sees it, with what it was sent. */
function startFakeRelay() {
  let desktop: Bun.ServerWebSocket<undefined> | undefined;
  const received: E2eeEnvelope[] = [];
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, server) => {
      const headers = { "Sec-WebSocket-Protocol": "stoa.v2" };
      return server.upgrade(req, { headers, data: undefined }) ? undefined : new Response("", { status: 400 });
    },
    websocket: {
      open: (ws) => void (desktop = ws),
      message: (_ws, raw) => {
        const msg = JSON.parse(String(raw)) as E2eeEnvelope;
        if (msg.type === "e2ee") received.push(msg);
      },
    },
  });
  const say = (msg: object) => desktop?.send(JSON.stringify(msg));
  const peers = async (...ids: string[]) => {
    say({ type: "peers", peers: ids.map((id) => ({ id, name: id, platform: "ios", via: "relay" })) });
    // The state takes another way to the gateway
    await Bun.sleep(30);
  };
  return { relay, received, say, peers };
}

test("through the relay, parts of a reply go out only while every phone can read them", async () => {
  const { relay, received, say, peers } = startFakeRelay();
  try {
    const origin = `http://127.0.0.1:${relay.port}`;
    const { send } = await startGateway({ relayOrigin: origin, relayRoomId: "room", desktopSecret: "desk", unwatchedStateMs: 150 });
    const lastState = async () => {
      await Bun.sleep(60);
      return (await decryptE2eeJson(received.at(-1) ?? {}, E2EE, "state")) as unknown as RemoteDesktopSnapshot & {
        _epoch: string;
      };
    };
    const write = async (content: string, sessions?: unknown[]) => {
      const snapshot = { sessionsRev: "v1", sessions, streamingOverlay: { msgId: "m", content, reasoning: "" } };
      send({ type: "state", snapshot } as unknown as GatewayMessage);
      return lastState();
    };
    const { _epoch } = await write("one", []);
    const tell = async (viewerId: string) =>
      say(await encryptE2eeJson({ _epoch, type: "reads_parts", viewerId }, E2EE, "command"));

    await peers("new");
    expect((await write("one two")).streamingOverlay?.content).toBe("one two");
    await tell("new");
    await Bun.sleep(60);
    expect((await write("one two three")).streamingOverlay).toMatchObject({ content: " three", after: { content: 7 } });
    // A phone that joins has nothing yet, and an older one cannot use a part
    say({ type: "request_state" });
    expect((await lastState()).streamingOverlay?.content).toBe("one two three");
    await peers("new", "old");
    expect((await write("one two three four")).streamingOverlay?.content).toBe("one two three four");
    await peers("new");
    expect((await write("one two three four five")).streamingOverlay?.content).toBe(" five");
    // Nobody is there to read it: the relay only gets the state now and then, and always all of it
    await peers();
    const before = received.length;
    for (const content of ["a", "a b", "a b c"]) await write(content);
    await Bun.sleep(150);
    expect(received.length - before).toBeLessThan(3);
    expect((await lastState()).streamingOverlay?.content).toBe("a b c");
    say({ type: "request_state" });
    expect((await lastState()).streamingOverlay?.content).toBe("a b c");
    await peers("new");
    expect((await write("a b c d")).streamingOverlay?.content).toBe(" d");
  } finally {
    void relay.stop(true);
  }
});

test("changed threads go out alone only while every phone can put them together", async () => {
  const { relay, received, say, peers } = startFakeRelay();
  try {
    const origin = `http://127.0.0.1:${relay.port}`;
    const options = { relayOrigin: origin, relayRoomId: "room", desktopSecret: "desk", allowLan: true };
    const { base, send } = await startGateway(options);
    const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: "read", args: "x".repeat(2000) }));
    const threads = (text: string, n: number) => [
      {
        id: "a",
        title: "A",
        messages: [
          { id: "m0", role: "user", content: "long ".repeat(20_000) },
          { id: "m1", role: "assistant", content: text, toolCalls: steps(n) },
        ],
      },
      { id: "b", title: "B", messages: [{ id: "m0", role: "user", content: "other" }] },
    ];
    type Sent = RemoteDesktopSnapshot & { _epoch: string };
    const last = async () => {
      await Bun.sleep(80);
      const envelope = received.findLast((m) => m.kind === "state") ?? { ct: "" };
      const state = (await decryptE2eeJson(envelope, E2EE, "state")) as unknown as Sent;
      return { state, size: envelope.ct.length, isDelta: "delta" in envelope };
    };
    let rev = 0;
    const change = (n: number) => {
      rev += 1;
      const snapshot = { sessionsRev: `v${rev}`, sessions: threads(`text ${n}`, n), streamingOverlay: null };
      send({ type: "state", snapshot } as unknown as GatewayMessage);
      return last();
    };
    await Bun.sleep(100);
    const { _epoch } = (await change(1)).state;
    const tell = async (viewerId: string, more: object) => {
      say(await encryptE2eeJson({ _epoch, type: "reads_parts", viewerId, ...more }, E2EE, "command"));
      await Bun.sleep(60);
    };

    // A phone that is already out there reads parts of a reply, but not of threads
    await peers("old");
    await tell("old", {});
    expect((await change(2)).state.sessions?.length).toBe(2);
    await peers("new");
    await tell("new", { sessions: true });
    const part = await change(3);
    expect([part.state.sessions, part.isDelta, part.state.sessionsRev]).toEqual([undefined, true, "v3"]);
    expect(part.state.sessionParts).toEqual({
      base: "v2",
      sessions: [
        {
          id: "a",
          title: "A",
          messages: ["m0", { id: "m1", role: "assistant", content: "text 3", toolCalls: ["c0", "c1", steps(3)[2]] }],
        },
        "b",
      ],
    });
    expect(part.size).toBeLessThan(6000);
    await peers("new", "old");
    expect((await change(4)).state.sessions?.length).toBe(2);
    await peers("new");
    expect((await change(5)).state.sessionParts?.base).toBe("v4");

    // Asked for by a phone that missed something, or that joins
    await tell("new", { sessions: true, resend: true });
    const whole = await last();
    expect([whole.state.sessions?.length, whole.isDelta]).toEqual([2, false]);
    expect((await change(6)).state.sessionParts?.base).toBe("v5");
    say({ type: "request_state" });
    expect((await last()).state.sessions?.length).toBe(2);
    expect((await change(7)).state.sessions?.length).toBe(2);
    await peers("new");
    expect((await change(8)).state.sessionParts?.base).toBe("v7");
    // What the relay refused is with no phone
    say({ type: "too_large", limit: 1000 });
    await Bun.sleep(30);
    expect((await change(9)).state.sessions?.length).toBe(2);
    expect((await change(10)).state.sessionParts?.base).toBe("v9");
    // The relay keeps the last whole state for whoever comes next
    await peers();
    const kept = await last();
    expect([kept.state.sessionsRev, kept.state.sessions?.length, kept.isDelta]).toEqual(["v10", 2, false]);

    const read = async (has: string, more: Record<string, string> = {}) => {
      const headers = { ...PHONE, "X-Stoa-Has": has, ...more };
      const { state } = (await (await fetch(`${base}/stoa/v1/status`, { headers })).json()) as { state: E2eeEnvelope };
      return (await decryptE2eeJson(state, E2EE, "state")) as unknown as Sent;
    };
    const reads = { "X-Stoa-Reads": "session-parts" };
    expect((await read("v9", reads)).sessionParts?.base).toBe("v9");
    expect((await read("v9")).sessions?.length).toBe(2);
    expect((await read("v2", reads)).sessions?.length).toBe(2);
    expect((await read("", reads)).sessions?.length).toBe(2);
    const same = await read("v10", reads);
    expect([same.sessions, same.sessionParts]).toEqual([undefined, undefined]);
  } finally {
    void relay.stop(true);
  }
});
