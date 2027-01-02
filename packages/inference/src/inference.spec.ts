import { describe, expect, test } from "bun:test";
import {
  buildAnthropicMessagesPayload,
  buildChatUrl,
  buildHardwareProfile,
  buildModelSpecFromHfFile,
  classifyFinishReason,
  createRepetitionGuard,
  detectCloudProvider,
  estimateKvCacheGbFromGguf,
  estimateTokens,
  evaluateModelFit,
  isCutOff,
  MODELS,
  parseGgufHeader,
  recommendLocalTuning,
  recommendRoute,
  resolveEffectiveBackend,
  resolveProviderCapabilities,
  restoreKvSlot,
  streamChat,
  versionedApiBase,
} from "./index";

function buildSyntheticGgufV3(entries: Array<{ key: string; type: "string" | "u32"; value: string | number }>): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushU32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    chunks.push(b);
  };
  const pushU64 = (v: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    new DataView(b.buffer).setUint32(4, Math.floor(v / 4294967296), true);
    chunks.push(b);
  };
  const pushStr = (s: string) => {
    const bytes = enc.encode(s);
    pushU64(bytes.byteLength);
    chunks.push(bytes);
  };
  chunks.push(enc.encode("GGUF"));
  pushU32(3); // version 3
  pushU64(120); // tensorCount
  pushU64(entries.length); // kvCount
  for (const e of entries) {
    pushStr(e.key);
    if (e.type === "string") {
      pushU32(8);
      pushStr(String(e.value));
    } else {
      pushU32(4);
      pushU32(Number(e.value));
    }
  }
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

describe("@stoa/inference pure package (zero nsh runtime dependency)", () => {
  test("routes Neutrino-2 to fermion on macOS/Linux and falls back to llama.cpp on Windows", () => {
    const neutrino = MODELS.find((m) => m.id === "neutrino-2");
    expect(neutrino).toBeDefined();
    if (!neutrino) return;
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "macos")).toBe("fermion");
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "windows")).toBe("llama.cpp");
  });

  test("hardware auto-tuner steps down draft speculation above 32K and tightens low-bit penalties", () => {
    const gemma12b = MODELS.find((m) => m.id === "gemma4-12b");
    const iq2 = MODELS.find((m) => m.id === "qwen3.5-35b-ud-iq2");
    expect(gemma12b).toBeDefined();
    expect(iq2).toBeDefined();
    if (!gemma12b || !iq2) return;

    const hw32 = buildHardwareProfile(32, true);
    const tune64k = recommendLocalTuning(gemma12b, hw32, { platform: "macos", desiredContext: "64k-q4" });
    expect(tune64k.specMode).not.toBe("draft");

    const hw16 = buildHardwareProfile(16, true);
    const tuneIq2 = recommendLocalTuning(iq2, hw16, { platform: "macos" });
    expect(tuneIq2.cpuMoeOffload).toBe(true);
    expect(tuneIq2.sampling.repeatPenalty).toBeGreaterThanOrEqual(1.08);
    expect(tuneIq2.sampling.presencePenalty).toBeGreaterThanOrEqual(0.25);
  });

  test("recommendRoute and createRepetitionGuard work completely standalone under Bun", () => {
    expect(recommendRoute("Fix async race condition", false).kind).toBe("hard");
    expect(recommendRoute("Describe screenshot", true).kind).toBe("vision");
    const guard = createRepetitionGuard();
    const phrase = "Let us double-check the KV cache budget immediately. ";
    expect([1, 2, 3, 4].map(() => Boolean(guard.push(phrase)))).toEqual([false, false, false, true]);
  });

  test("buildModelSpecFromHfFile hashes long slugs deterministically without Node/nsh crypto globals", () => {
    const longFile = {
      repoId: "bartowski/Very-Long-Organization-Model-Name-Instruct-GGUF",
      fileName: "Very-Long-Organization-Model-Name-Instruct-Q4_K_M.gguf",
      quant: "Q4_K_M",
      sizeBytes: 4_500_000_000,
      sizeGb: 4.5,
    };
    const specA = buildModelSpecFromHfFile(longFile);
    const specB = buildModelSpecFromHfFile(longFile);
    expect(specA.id).toBe(specB.id);
    expect(specA.id.length).toBeLessThanOrEqual(44);
    expect(specA.id).toMatch(/-[0-9a-f]{8}$/);
  });

  test("parseGgufHeader decodes GGUF v3 metadata and feeds dynamic KV math & auto-tuner", () => {
    const buf = buildSyntheticGgufV3([
      { key: "general.architecture", type: "string", value: "qwen3" },
      { key: "general.name", type: "string", value: "Qwen3-30B-A3B" },
      { key: "general.file_type", type: "u32", value: 19 }, // IQ2_XXS (~2.06 bpw)
      { key: "qwen3.block_count", type: "u32", value: 48 },
      { key: "qwen3.attention.head_count", type: "u32", value: 32 },
      { key: "qwen3.attention.head_count_kv", type: "u32", value: 4 },
      { key: "qwen3.embedding_length", type: "u32", value: 4096 },
      { key: "qwen3.context_length", type: "u32", value: 131072 },
      { key: "qwen3.expert_count", type: "u32", value: 128 },
      { key: "qwen3.expert_used_count", type: "u32", value: 8 },
    ]);
    const meta = parseGgufHeader(buf);
    expect(meta).not.toBeNull();
    if (!meta) return;
    expect(meta.version).toBe(3);
    expect(meta.architecture).toBe("qwen3");
    expect(meta.blockCount).toBe(48);
    expect(meta.kvHeadCount).toBe(4);
    expect(meta.headDim).toBe(128);
    expect(meta.contextLength).toBe(131072);
    expect(meta.isMoe).toBe(true);
    expect(meta.estimatedBpw).toBeCloseTo(2.06, 2);

    const kv32q8 = estimateKvCacheGbFromGguf(meta, 32768, 1, 1);
    expect(kv32q8).toBeGreaterThan(1.0);
    const fit = evaluateModelFit(12, "32k-q8", 24, 0, meta);
    expect(fit.status).toBe("fits");

    const customModel = {
      ...MODELS[0],
      quant: "Q4_K_M",
      isMoe: false,
      isUltraLowBit: false,
      rssGb: 12,
    };
    const tuned = recommendLocalTuning(customModel, buildHardwareProfile(16, true), {
      platform: "macos",
      ggufMeta: meta,
    });
    expect(tuned.cpuMoeOffload).toBe(true);
    expect(tuned.sampling.repeatPenalty).toBeGreaterThanOrEqual(1.08);
  });

  test("resolveProviderCapabilities supports explicit Anthropic proxies & DeepSeek cutoffs", () => {
    const proxyCaps = resolveProviderCapabilities("https://llm-proxy.internal/v1", {
      protocol: "anthropic",
    });
    expect(proxyCaps.protocol).toBe("anthropic");
    expect(proxyCaps.authScheme).toBe("anthropic-key");
    expect(proxyCaps.extraHeaders?.["anthropic-version"]).toBe("2023-06-01");

    expect(isCutOff("insufficient_system_resource")).toBe(true);
    expect(isCutOff("aborted")).toBe(true);
    expect(classifyFinishReason("repetition_loop")).toBe("repetition_loop");
    expect(classifyFinishReason("refusal")).toBe("refusal");
    expect(classifyFinishReason(undefined, true)).toBe("incomplete");
  });

  test("capability-scored router respects hasReadyCloud and selects local models by capability", () => {
    const localPool = [
      { id: "small-text", ramGb: 3, maxContextTokens: 16384 },
      { id: "vision-6b", supportsVision: true, ramGb: 5, maxContextTokens: 32768 },
      { id: "big-128k", ramGb: 14, maxContextTokens: 131072 },
    ];
    expect(
      recommendRoute("Inspect screenshot", true, { cachedLocalModels: localPool }).suggestedModelId,
    ).toBe("vision-6b");
    const longOffline = recommendRoute("a".repeat(16000), false, {
      cachedLocalModels: localPool,
      hasReadyCloud: false,
    });
    expect(longOffline.suggestedRoute).toBe("local");
    expect(longOffline.suggestedModelId).toBe("big-128k");
  });

  test("a small model only answers when no larger one can", () => {
    const small = { id: "small", supportsVision: true, ramGb: 3.4 };
    const large = { id: "large", supportsVision: true, ramGb: 7.7 };
    const picks = (cachedLocalModels: (typeof small & { fits?: boolean })[]) =>
      [false, true].map((hasImage) => recommendRoute("Hello there", hasImage, { cachedLocalModels }).suggestedModelId);
    expect(picks([large, small])).toEqual(["large", "large"]);
    expect(picks([{ ...large, fits: false }, small])).toEqual(["small", "small"]);
    expect(picks([{ ...large, supportsVision: false }, small])).toEqual(["large", "small"]);
  });

  test("versionedApiBase and buildChatUrl preserve Azure-style query strings", () => {
    const azureBase = "https://my-res.openai.azure.com/openai/deployments/gpt4?api-version=2024-06-01";
    expect(versionedApiBase(azureBase)).toBe(
      "https://my-res.openai.azure.com/openai/deployments/gpt4/v1?api-version=2024-06-01",
    );
    expect(buildChatUrl(azureBase)).toBe(
      "https://my-res.openai.azure.com/openai/deployments/gpt4/v1/chat/completions?api-version=2024-06-01",
    );
    const fullChat = "https://my-res.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-06-01";
    expect(buildChatUrl(fullChat)).toBe(fullChat);
  });

  test("parseGgufHeader safely bails out on deeply nested GGUF arrays without stack overflow", () => {
    const parts: Uint8Array[] = [];
    const pushU32 = (v: number) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, v, true);
      parts.push(b);
    };
    const pushU64 = (v: number) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setUint32(0, v, true);
      parts.push(b);
    };
    pushU32(0x46554747); // GGUF
    pushU32(3); // v3
    pushU64(0); // tensors
    pushU64(1); // kvCount
    const keyBytes = new TextEncoder().encode("nested.bomb");
    pushU64(keyBytes.length);
    parts.push(keyBytes);
    pushU32(9); // array
    for (let i = 0; i < 20; i++) {
      pushU32(9); // elemType = array
      pushU64(1); // count = 1
    }
    const total = parts.reduce((n, p) => n + p.length, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      merged.set(p, off);
      off += p.length;
    }
    const parsed = parseGgufHeader(merged);
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe(3);
  });

  test("shared estimateTokens stays bounded and accurate on multi-MB inputs", () => {
    expect(estimateTokens("Hello world")).toBeGreaterThan(0);
    expect(estimateTokens("你好世界")).toBe(4);
    const big = "abcdef1234 ".repeat(400_000); // ~4.4 MB
    const t0 = performance.now();
    const tokens = estimateTokens(big);
    expect(tokens).toBeGreaterThan(1_000_000);
    expect(performance.now() - t0).toBeLessThan(100);
  });

  test("streamChat surfaces SSE stall timeout instead of silently completing as partial success", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'),
          );
          // Never closes or sends more chunks -> must hit streamIdleTimeoutMs
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    try {
      const ctrl = new AbortController();
      let errMsg = "";
      try {
        await streamChat({
          route: "cloud",
          baseUrl: "https://example.invalid/v1",
          apiKey: "test-key",
          modelId: "test-model",
          systemPrompt: "",
          history: [{ id: "u1", role: "user", content: "hello" }],
          enableThinking: false,
          cachePrompt: false,
          maxTokens: 64,
          signal: ctrl.signal,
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

  test("versionedApiBase and buildChatUrl preserve Gemini /v1beta/openai without appending /v1", () => {
    const gemini = "https://generativelanguage.googleapis.com/v1beta/openai";
    expect(versionedApiBase(gemini)).toBe(gemini);
    expect(buildChatUrl(gemini)).toBe(`${gemini}/chat/completions`);
    expect(versionedApiBase("https://api.openai.com")).toBe("https://api.openai.com/v1");
    expect(buildChatUrl("https://api.openai.com")).toBe("https://api.openai.com/v1/chat/completions");
  });

  test("streamChat keeps parallel index:0 tool calls distinct, deduplicates repeated names, and handles indexless chunks", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const sse = [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"read_file","arguments":"\\"a.ts\\"}"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_b","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"\\"b.ts\\"}"}}]}}]}',
        'data: {"choices":[{"finish_reason":"tool_calls","delta":{}}]}',
        "data: [DONE]",
        "",
      ].join("\n\n");
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    try {
      const res = await streamChat({
        route: "cloud",
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        modelId: "test-model",
        systemPrompt: "",
        history: [{ id: "u1", role: "user", content: "read both files" }],
        enableThinking: false,
        cachePrompt: false,
        maxTokens: 128,
        signal: new AbortController().signal,
        onDelta: () => {},
      });
      expect(res.toolCalls).toEqual([
        { id: "call_a", name: "read_file", args: '{"path":"a.ts"}' },
        { id: "call_b", name: "read_file", args: '{"path":"b.ts"}' },
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("recommendRoute filters out fits:false models on hard and long tiers and detectCloudProvider enforces URL boundaries", () => {
    const models = [
      { id: "fits-8b", ramGb: 6, maxContextTokens: 32768, fits: true },
      { id: "oom-70b", ramGb: 42, maxContextTokens: 131072, fits: false },
    ];
    expect(
      recommendRoute("Debug this complex async race condition and refactor", false, {
        cachedLocalModels: models,
        hasReadyCloud: false,
      }).suggestedModelId,
    ).toBe("fits-8b");
    expect(
      recommendRoute("x".repeat(16000), false, {
        cachedLocalModels: models,
        hasReadyCloud: false,
      }).suggestedModelId,
    ).toBe("fits-8b");

    const customUrls = { custom: "http://127.0.0.1:808", "local-gateway": "http://127.0.0.1:8080/v1" };
    expect(detectCloudProvider("http://127.0.0.1:8080/v1", customUrls)?.id).toBe("local-gateway");
    expect(detectCloudProvider("http://127.0.0.1:808/v1", customUrls)?.id).toBe("custom");
  });

  test("streamChat omits Anthropic thinking and output_config when enableThinking is false", async () => {
    const origFetch = globalThis.fetch;
    let sentBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const sse = [
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
        "",
      ].join("\n\n");
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    try {
      await streamChat({
        route: "cloud",
        baseUrl: "https://api.anthropic.com/v1",
        apiKey: "test-key",
        modelId: "claude-opus-4-6",
        systemPrompt: "",
        history: [{ id: "u1", role: "user", content: "hi" }],
        enableThinking: false,
        reasoningEffort: "high",
        cachePrompt: false,
        maxTokens: 128,
        signal: new AbortController().signal,
        onDelta: () => {},
      });
      expect(sentBody).not.toBeNull();
      expect(sentBody!["thinking"]).toBeUndefined();
      expect(sentBody!["output_config"]).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("restoreKvSlot coalesces concurrent identical calls and OpenRouter Anthropic marks rolling cache breakpoint on tool rounds", async () => {
    const origFetch = globalThis.fetch;
    let restoreCalls = 0;
    let sentMessages: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes("/slots/0?action=restore")) {
        restoreCalls++;
        await new Promise((r) => setTimeout(r, 15));
        return new Response("{}", { status: 200 });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<Record<string, unknown>> };
      sentMessages = body.messages ?? [];
      const sse = [
        'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}',
        "data: [DONE]",
        "",
      ].join("\n\n");
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const [a, b] = await Promise.all([
        restoreKvSlot("http://127.0.0.1:8080", "stoa-test.bin"),
        restoreKvSlot("http://127.0.0.1:8080", "stoa-test.bin"),
      ]);
      expect(a).toBe(true);
      expect(b).toBe(true);
      expect(restoreCalls).toBe(1);

      await streamChat({
        route: "cloud",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "or-key",
        modelId: "anthropic/claude-sonnet-4.5",
        systemPrompt: "sys",
        history: [{ id: "u1", role: "user", content: "check" }],
        extraMessages: [
          { role: "assistant", content: "calling tool" },
          { role: "tool", tool_call_id: "c1", content: "tool output" },
        ],
        enableThinking: false,
        cachePrompt: true,
        maxTokens: 64,
        signal: new AbortController().signal,
        onDelta: () => {},
      });
      const lastMsg = sentMessages[sentMessages.length - 1];
      expect(lastMsg).toBeDefined();
      const content = lastMsg?.content;
      expect(Array.isArray(content)).toBe(true);
      if (Array.isArray(content)) {
        expect((content[0] as Record<string, unknown>)?.cache_control).toEqual({ type: "ephemeral" });
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("buildAnthropicMessagesPayload forwards recent _toolImages as image blocks and prunes older screenshots to 2", () => {
    const img1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const img2 = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
    const img3 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const payload = buildAnthropicMessagesPayload(
      [{ id: "u1", role: "user", content: "verify simulator" }],
      [
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "sim__screenshot", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "shot 1", _toolImages: [img1] },
        { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "sim__screenshot", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c2", content: "shot 2", _toolImages: [img2] },
        { role: "assistant", content: null, tool_calls: [{ id: "c3", type: "function", function: { name: "sim__screenshot", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c3", content: "shot 3", _toolImages: [img3] },
      ],
      false,
    );
    const toolResults = payload
      .flatMap((m) => (Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : []))
      .filter((b) => b.type === "tool_result");
    expect(toolResults.length).toBe(3);
    // Oldest screenshot (c1) is pruned to plain text; c2 and c3 carry image blocks
    expect(typeof toolResults[0]?.content).toBe("string");
    expect(Array.isArray(toolResults[1]?.content)).toBe(true);
    expect(Array.isArray(toolResults[2]?.content)).toBe(true);
    const c2Blocks = toolResults[1]?.content as Array<Record<string, unknown>>;
    expect(c2Blocks[1]?.type).toBe("image");
  });

  test("streamChat to Anthropic preserves native tool_result image blocks AND trailing user supplement messages", async () => {
    const img = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let sentMessages: Array<Record<string, unknown>> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<Record<string, unknown>> };
      sentMessages = body.messages ?? [];
      const sse = [
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      ].join("");
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
    try {
      await streamChat({
        route: "cloud",
        baseUrl: "https://api.anthropic.com",
        apiKey: "test-key",
        modelId: "claude-sonnet-4-6",
        systemPrompt: "sys",
        history: [{ id: "u1", role: "user", content: "verify" }],
        extraMessages: [
          { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "sim__screenshot", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "c1", content: "Captured frame", _toolImages: [img] },
          { role: "user", content: "Also check the header contrast" },
        ],
        maxTokens: 64,
        signal: new AbortController().signal,
        onDelta: () => {},
      });
      const lastUser = sentMessages[sentMessages.length - 1];
      const blocks = Array.isArray(lastUser?.content) ? (lastUser.content as Array<Record<string, unknown>>) : [];
      const toolResult = blocks.find((b) => b.type === "tool_result");
      const trailingText = blocks.find((b) => b.type === "text" && b.text === "Also check the header contrast");
      expect(toolResult).toBeDefined();
      expect(Array.isArray(toolResult?.content)).toBe(true);
      const trBlocks = toolResult?.content as Array<Record<string, unknown>>;
      expect(trBlocks.some((b) => b.type === "image")).toBe(true);
      expect(trailingText).toBeDefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
