import en from "../../locales/en.json";
import zh from "../../locales/zh-CN.json";
import { explainError } from "../harness/error-help";
import { isContextOverflowError } from "../secret-mask";
import { isFailoverEligibleError } from "./provider-pool";
import { describe, expect, test } from "nsh/test";
import { dropSignedThinking, streamChat, type StreamChatParams } from "./client";
import { fetchProviderModels } from "./cloud-presets";
import type { OpenAIToolDef } from "../harness";
import type { ChatMessage } from "../types";

function makeChunkedSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  let idx = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(encoder.encode(chunks[idx++]));
      } else {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Streaming SSE client (OpenAI & Anthropic)", () => {
  test("assembles cross-chunk OpenAI deltas, reasoning_content, and tool_calls", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      makeChunkedSseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"Think"}}]}\n',
        'data: {"choices":[{"delta":{"content":"Hel',
        'lo ","tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_","arguments":"{\\"path\\":"}}]}}]}\n',
        'data: {"choices":[{"delta":{"content":"world","tool_calls":[{"index":0,"function":{"name":"file","arguments":"\\"a.ts\\"}"}}]},"finish_reason":"tool_calls"}]}\n',
        "data: [DONE]\n",
      ])) as typeof fetch;

    try {
      let content = "";
      let reasoning = "";
      const res = await streamChat({
        route: "local",
        baseUrl: "http://127.0.0.1:8080",
        systemPrompt: "sys",
        history: [{ id: "u1", role: "user", content: "hi" }],
        enableThinking: true,
        cachePrompt: true,
        maxTokens: 128,
        temperature: 0.2,
        signal: new AbortController().signal,
        onDelta: (p) => {
          if (p.content) content += p.content;
          if (p.reasoning) reasoning += p.reasoning;
        },
      });
      expect(reasoning).toBe("Think");
      expect(content).toBe("Hello world");
      expect(res.finishReason).toBe("tool_calls");
      expect(res.toolCalls).toEqual([
        { id: "call_1", name: "read_file", args: '{"path":"a.ts"}' },
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("assembles Anthropic SSE text_delta, thinking_delta, and tool_use input_json_delta", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      makeChunkedSseResponse([
        'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Plan"}}\n',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Done"}}\n',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_1","name":"calc"}}\n',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"x\\":1}"}}\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":42}}\n',
      ])) as typeof fetch;

    try {
      let content = "";
      let reasoning = "";
      const res = await streamChat({
        route: "cloud",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "test-key",
        modelId: "claude-sonnet-5-6",
        systemPrompt: "sys",
        history: [{ id: "u1", role: "user", content: "hi" }],
        enableThinking: true,
        cachePrompt: true,
        maxTokens: 128,
        temperature: 0.2,
        signal: new AbortController().signal,
        onDelta: (p) => {
          if (p.content) content += p.content;
          if (p.reasoning) reasoning += p.reasoning;
        },
      });
      expect(reasoning).toBe("Plan");
      expect(content).toBe("Done");
      expect(res.metrics.predictedN).toBe(42);
      expect(res.toolCalls).toEqual([{ id: "tu_1", name: "calc", args: '{"x":1}' }]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("aborts stalled SSE streams when per-chunk idle timeout expires", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode('data: {"choices":[{"delta":{"content":"first"}}]}\n'),
          );
          // Intentionally never enqueue another chunk or close
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    try {
      let errMsg = "";
      try {
        await streamChat({
          route: "local",
          baseUrl: "http://127.0.0.1:8080",
          systemPrompt: "sys",
          history: [{ id: "u1", role: "user", content: "hi" }],
          enableThinking: false,
          cachePrompt: true,
          maxTokens: 128,
          temperature: 0.2,
          signal: new AbortController().signal,
          streamIdleTimeoutMs: 40,
          onDelta: () => {},
        });
      } catch (err) {
        errMsg = err instanceof Error ? err.message : String(err);
      }
      expect(errMsg).toContain("Stream stalled");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

type Body = Record<string, unknown> & { messages: Array<Record<string, unknown>> };

const events = (...list: object[]) =>
  new Response(list.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
const chunk = (delta: object, finish_reason: string | null = null) => ({
  choices: [{ delta, finish_reason }],
});
const badRequest = (message: string) => Response.json({ error: { message } }, { status: 400 });

/** Answers requests in order, the last answer again and again, and returns what was sent. */
async function withReplies<T>(replies: Array<() => Response>, run: () => Promise<T>) {
  const original = globalThis.fetch;
  const sent: Body[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Body);
    return replies[Math.min(sent.length, replies.length) - 1]();
  }) as typeof fetch;
  try {
    return { result: await run(), sent };
  } finally {
    globalThis.fetch = original;
  }
}

const TOOL: OpenAIToolDef = {
  type: "function",
  function: { name: "calc", description: "Adds", parameters: { type: "object" } },
};

const ask = (over: Partial<StreamChatParams> = {}) =>
  streamChat({
    route: "cloud",
    baseUrl: "https://api.anthropic.com/v1",
    apiKey: "test-key",
    modelId: "claude-sonnet-5-6",
    systemPrompt: "sys",
    history: [{ id: "u1", role: "user", content: "hi" }],
    enableThinking: true,
    cachePrompt: true,
    maxTokens: 128,
    temperature: 0.2,
    tools: [TOOL],
    signal: new AbortController().signal,
    onDelta: () => undefined,
    ...over,
  });

const done = () => events({ type: "message_delta", delta: { stop_reason: "end_turn" } });
const okChat = () => events(chunk({ content: "ok" }, "stop"));
const result = { role: "tool", tool_call_id: "tu_1", content: "2" };

/** A Claude reply that thinks, says something and calls a tool. */
const claudeRound = (stop_reason = "tool_use") => () =>
  events(
    { type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 900 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Plan" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig==" } },
    { type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: "xyz" } },
    { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "Let me see" } },
    { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "tu_1", name: "calc", input: {} } },
    { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"x":1}' } },
    { type: "message_delta", delta: { stop_reason } },
  );

test("Claude gets no sampling settings, and the parts that stay the same are marked for its cache", async () => {
  const history: ChatMessage[] = [
    { id: "u1", role: "user", content: "first" },
    { id: "a1", role: "assistant", content: "answer" },
    { id: "u2", role: "user", content: "second" },
  ];
  const { sent } = await withReplies([done], () => ask({ history, modelId: "" }));
  const [body] = sent;
  expect(body.model).toBe("claude-sonnet-5-6");
  for (const key of ["temperature", "top_p", "top_k"]) expect(key in body).toBe(false);
  const mark = { type: "ephemeral" };
  expect(body.cache_control).toEqual(mark);
  expect(body.system).toEqual([{ type: "text", text: "sys", cache_control: mark }]);
  expect(body.messages.map((m) => m.content)).toEqual([
    [{ type: "text", text: "first" }],
    [{ type: "text", text: "answer", cache_control: mark }],
    [{ type: "text", text: "second" }],
  ]);
});

test("Claude's thinking goes back unchanged with the tool result, and to no other model", async () => {
  const { result: round } = await withReplies([claudeRound()], () => ask());
  expect(round.metrics.cacheN).toBe(900);
  const extraMessages = [round.assistantTurn!, result];
  const { sent } = await withReplies([done], () => ask({ extraMessages }));
  expect(sent[0].messages[1].content).toEqual([
    { type: "thinking", thinking: "Plan", signature: "sig==" },
    { type: "redacted_thinking", data: "xyz" },
    { type: "text", text: "Let me see" },
    { type: "tool_use", id: "tu_1", name: "calc", input: { x: 1 } },
  ]);

  const short = await withReplies([done], () => ask({ extraMessages: dropSignedThinking(extraMessages) }));
  expect(JSON.stringify(short.sent[0].messages)).not.toContain("thinking");
  expect(JSON.stringify(short.sent[0].messages)).toContain("Let me see");

  const others = { baseUrl: "https://fake.test/v1", modelId: "m", extraMessages };
  const other = await withReplies([okChat], () => ask(others));
  expect(other.sent[0].messages[2]).toEqual({
    role: "assistant",
    content: "Let me see",
    tool_calls: [{ id: "tu_1", type: "function", function: { name: "calc", arguments: '{"x":1}' } }],
  });
});

test("a tool call in a reply that was cut off or refused is not passed on", async () => {
  for (const reason of ["max_tokens", "refusal"]) {
    const { result: res } = await withReplies([claudeRound(reason)], () => ask());
    expect(res.toolCalls).toEqual([]);
    expect(res.finishReason).toBe(reason);
  }
  const call = { tool_calls: [{ index: 0, id: "c", function: { name: "calc", arguments: '{"x"' } }] };
  const { result: cut } = await withReplies([() => events(chunk(call, "length"))], () =>
    ask({ baseUrl: "https://fake.test/v1" }),
  );
  expect(cut.toolCalls).toEqual([]);
});

test("tools stay in the request when the model may no longer call them", async () => {
  const claude = await withReplies([done], () => ask({ noToolCalls: true }));
  expect([(claude.sent[0].tools as unknown[]).length, claude.sent[0].tool_choice]).toEqual([1, { type: "none" }]);
  const other = await withReplies([okChat], () => ask({ baseUrl: "https://fake.test/v1", noToolCalls: true }));
  expect([(other.sent[0].tools as unknown[]).length, other.sent[0].tool_choice]).toEqual([1, "none"]);
});

test("settings a model turns down are left out, now and in its later requests", async () => {
  const at = { baseUrl: "https://reasoning.test/v1", modelId: "deep-1" };
  const refusals = [
    () => badRequest("Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' instead."),
    () => badRequest(`${"x".repeat(200)} 'temperature' does not support 0.2 with this model.`),
    okChat,
  ];
  const first = await withReplies(refusals, () => ask(at));
  expect(first.sent.length).toBe(3);
  const settings = (b: Body) => [b.temperature, b.max_tokens, b.max_completion_tokens];
  expect(settings(first.sent[2])).toEqual([undefined, undefined, 128]);
  const later = await withReplies([okChat], () => ask(at));
  expect(later.sent.map(settings)).toEqual([[undefined, undefined, 128]]);
  const other = await withReplies([okChat], () => ask({ ...at, modelId: "plain-1" }));
  expect(settings(other.sent[0])).toEqual([0.2, 128, undefined]);
});

test("Claude is asked to show its thinking, unless the model cannot think that way", async () => {
  const { sent } = await withReplies([done], () => ask());
  expect(sent[0].thinking).toEqual({ type: "adaptive", display: "summarized" });

  const older = { modelId: "claude-older" };
  const turnedDown = () => badRequest("adaptive thinking is not supported on this model");
  const first = await withReplies([turnedDown, done], () => ask(older));
  expect(first.sent.map((b) => "thinking" in b)).toEqual([true, false]);
  const later = await withReplies([done], () => ask(older));
  expect(later.sent.map((b) => "thinking" in b)).toEqual([false]);
});

test("any other bad request is reported at once", async () => {
  let message = "";
  const { sent } = await withReplies([() => badRequest("unknown model")], () =>
    ask({ baseUrl: "https://fake.test/v1" }).catch((err: Error) => void (message = err.message)),
  );
  expect(sent.length).toBe(1);
  expect(message).toContain("HTTP 400");
});

/** What the user reads when a service answers a request with this. */
const refusal = async (body: unknown, status = 400, over: Partial<StreamChatParams> = {}) => {
  let message = "";
  const reply = () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  await withReplies([reply], () =>
    ask({ baseUrl: "https://fake.test/v1", ...over }).catch((err: Error) => void (message = err.message)),
  );
  return message;
};
const preamble = "Something about this request was not right. ".repeat(6);

test("a conversation that is too long is known by any part of the provider's answer", async () => {
  const openAi = { error: { message: preamble, type: "invalid_request_error", param: "input", code: "context_length_exceeded" } };
  const wrapped = { error: { message: "Provider returned error", code: 400, metadata: { raw: JSON.stringify(openAi), provider_name: "OpenAI" } } };
  const groq = { error: { message: `${preamble}Please reduce the length of the messages or completion.`, code: "x" } };
  const gemini = [{ error: { code: 400, message: `${preamble}The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).`, status: "INVALID_ARGUMENT" } }];
  for (const body of [openAi, wrapped, groq, gemini]) {
    const message = await refusal(body);
    expect(isContextOverflowError(message)).toBe(true);
    expect(message.startsWith("Cloud API HTTP 400: Something")).toBe(true);
    expect(message.length < 260).toBe(true);
  }
  const claude = { type: "error", error: { type: "invalid_request_error", message: `${preamble}prompt is too long: 9 tokens > 8 maximum` } };
  expect(isContextOverflowError(await refusal(claude, 400, { baseUrl: "https://api.anthropic.com/v1" }))).toBe(true);
});

test("what the provider quotes of the request is not taken for its own words", async () => {
  const quoted = { detail: [{ loc: ["body", "x"], msg: "Field required", input: "why context_length_exceeded or insufficient_quota?" }] };
  expect(await refusal(quoted, 422)).toBe("Cloud API HTTP 422: Field required");
  const perMinute = { error: { message: `Request too large on tokens per minute (TPM): Limit 6000. ${preamble}`, code: "rate_limit_exceeded" } };
  expect(isContextOverflowError(await refusal(perMinute, 413))).toBe(false);
});

test("a spent balance is known although it is said late, and lets another provider take over", async () => {
  const message = await refusal({ error: { message: `${preamble}Your credit balance is too low.` } });
  expect(isFailoverEligibleError(message)).toBe(true);
  expect(explainError(message, { locale: "en", cloud: true, model: "M" })?.text.split("\n")[0]).toBe(
    en.errors.noCredit.replace("{{model}}", "M"),
  );
});

test("a secret in an error is masked, also where the text is cut", async () => {
  const secret = `sk-proj-${"a1B2".repeat(20)}`;
  const message = await refusal({ error: { message: `${"x ".repeat(65)}${secret}` } });
  expect(message).toContain("[REDACTED_OPENAI_KEY]");
  expect(message.includes("sk-proj")).toBe(false);
});

test("an answer that is not JSON or never ends is still reported", async () => {
  expect(await refusal("<html>Bad gateway</html>", 500)).toBe("Cloud API HTTP 500: <html>Bad gateway</html>");
  expect(await refusal("", 500)).toBe("Cloud API HTTP 500");
  let isEnded = false;
  const endless = new ReadableStream<Uint8Array>({
    pull: (c) => c.enqueue(new Uint8Array(16_384).fill(120)),
    cancel: () => void (isEnded = true),
  });
  const { result: message } = await withReplies([() => new Response(endless, { status: 500 })], () =>
    ask({ baseUrl: "https://fake.test/v1" }).then(() => "", (err: Error) => err.message),
  );
  expect(message.startsWith("Cloud API HTTP 500: xxx")).toBe(true);
  expect(isEnded).toBe(true);
});

test("reasoning and signatures of other providers go back with the tool result", async () => {
  const at = { baseUrl: "https://fake.test/v1", modelId: "m" };
  const call = { index: 0, id: "tu_1", function: { name: "calc", arguments: "{}" } };
  const signature = { google: { thought_signature: "g==" } };
  const reply = () =>
    events(
      chunk({ reasoning_content: "Think " }),
      chunk({ reasoning_content: "hard" }),
      chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "A", signature: null }] }),
      chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "B" }] }),
      chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, signature: "s" }] }),
      chunk({ tool_calls: [{ ...call, extra_content: signature }] }, "tool_calls"),
    );
  const { result: round } = await withReplies([reply], () => ask(at));
  const { sent } = await withReplies([okChat], () =>
    ask({ ...at, extraMessages: [round.assistantTurn!, result] }),
  );
  expect(sent[0].messages[2]).toEqual({
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "tu_1", type: "function", function: { name: "calc", arguments: "{}" }, extra_content: signature },
    ],
    reasoning_content: "Think hard",
    reasoning_details: [{ type: "reasoning.text", index: 0, text: "AB", signature: "s" }],
  });
});

test("DeepSeek gets the reasoning of earlier replies, and only DeepSeek", async () => {
  const history: ChatMessage[] = [
    { id: "u1", role: "user", content: "one" },
    { id: "a1", role: "assistant", content: "1", reasoning: "because" },
    { id: "u2", role: "user", content: "two" },
    { id: "a2", role: "assistant", content: "2" },
    { id: "u3", role: "user", content: "three" },
  ];
  const reasoningAt = async (baseUrl: string) => {
    const { sent } = await withReplies([okChat], () => ask({ baseUrl, modelId: "m", history }));
    return sent[0].messages.filter((m) => m.role === "assistant").map((m) => m.reasoning_content);
  };
  expect(await reasoningAt("https://api.deepseek.com")).toEqual(["because", ""]);
  expect(await reasoningAt("https://fake.test/v1")).toEqual([undefined, undefined]);
});

test("Claude through OpenRouter is asked to cache too, other models there are not", async () => {
  const marks = async (modelId: string) => {
    const { sent } = await withReplies([okChat], () => ask({ baseUrl: "https://openrouter.ai/api/v1", modelId }));
    return JSON.stringify(sent[0]).split("cache_control").length - 1;
  };
  expect(await marks("anthropic/claude-sonnet-5.6")).toBe(2);
  expect(await marks("openai/gpt-6.2-sol")).toBe(0);
});

test("the model list of a provider is kept whole", async () => {
  const original = globalThis.fetch;
  const data = Array.from({ length: 300 }, (_, i) => ({ id: `model-${i}` }));
  globalThis.fetch = (async () => Response.json({ data })) as typeof fetch;
  try {
    expect((await fetchProviderModels("https://fake.test/v1", "k")).models.length).toBe(300);
  } finally {
    globalThis.fetch = original;
  }
});

/** Asks a service that takes `answerMs` until it begins to answer; the first word comes after another `bodyMs`. */
async function askSlow(over: Partial<StreamChatParams>, answerMs: number, bodyMs = 0): Promise<string> {
  const original = globalThis.fetch;
  globalThis.fetch = ((_url: string, init?: RequestInit) =>
    new Promise((resolve, reject) => {
      const headers = { "Content-Type": "text/event-stream" };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n'));
            controller.close();
          }, answerMs + bodyMs);
        },
      });
      setTimeout(() => resolve(new Response(stream, { headers })), answerMs);
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    })) as typeof fetch;
  let said = "";
  try {
    await ask({ baseUrl: "https://api.deepseek.com/v1", responseTimeoutMs: 40, onDelta: (d) => (said += d.content ?? ""), ...over });
    return said;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    globalThis.fetch = original;
  }
}

test("a cloud service that never begins to answer is given up, so that another can take over", async () => {
  for (const baseUrl of ["https://api.deepseek.com/v1", "https://api.anthropic.com/v1"]) {
    const error = await askSlow({ baseUrl }, 400);
    expect(isFailoverEligibleError(error)).toBe(true);
    const told = (locale: "en" | "zh") => explainError(error, { locale, cloud: true, model: "M" })?.text.split("\n")[0];
    expect([told("en"), told("zh")]).toEqual([en.errors.timeout, zh.errors.timeout].map((t) => t.replace("{{model}}", "M")));
  }
});

test("only the wait for the first sign counts, and only for services on the internet", async () => {
  expect(await askSlow({}, 5, 120)).toBe("ok");
  for (const baseUrl of ["http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://192.168.1.20:8000/v1", "http://studio.local:8000/v1", "http://[::1]:8000/v1"]) {
    expect([baseUrl, await askSlow({ baseUrl }, 120)]).toEqual([baseUrl, "ok"]);
  }
  expect(await askSlow({ route: "local", baseUrl: "http://127.0.0.1:8080" }, 120)).toBe("ok");
});

test("the user's own stop is not a service that took too long", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 10);
  const error = await askSlow({ signal: stop.signal }, 400);
  expect(error).toContain("Aborted");
  expect(isFailoverEligibleError(error)).toBe(false);
  // Also while the answer is under way
  const later = new AbortController();
  setTimeout(() => later.abort(), 30);
  expect(await askSlow({ signal: later.signal }, 5, 400)).not.toContain("timed out");
});
