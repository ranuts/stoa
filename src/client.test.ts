import { describe, expect, test } from "nsh/test";
import { streamChat } from "./client";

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
        modelId: "claude-sonnet-4-20250514",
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
