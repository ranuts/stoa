import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  completeOpenRouterOAuthIfPresent,
  defaultWebSettings,
  isValidHttpUrl,
  startOpenRouterOAuth,
  streamWebCompletion,
  type WebMessage,
  type WebProviderId,
  type WebSettings,
} from "./web-providers";
import { SESSION_KEYS_KEY, STORAGE_SETTINGS_KEY, followWebSettings, loadWebSettings, saveWebSettings } from "./web-settings";

function memoryStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

function stubGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

const realFetch = globalThis.fetch;
let requests: Array<{ url: string; body: string }> = [];

function stubFetch(responseBody: string): void {
  stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    requests.push({ url, body: String(init?.body) });
    return new Response(responseBody);
  });
}

beforeEach(() => {
  requests = [];
});
afterEach(() => {
  stubGlobal("fetch", realFetch);
});

describe("OpenRouter OAuth", () => {
  let assigned = "";
  let cleanedUrl = "";

  function openPage(search: string): void {
    cleanedUrl = "";
    stubGlobal("window", {
      location: {
        origin: "https://stoa.test",
        pathname: "/",
        hash: "",
        search,
        assign: (url: string) => {
          assigned = url;
        },
      },
      history: {
        replaceState: (_state: unknown, _title: string, url: string) => {
          cleanedUrl = url;
        },
      },
    });
  }

  beforeEach(() => {
    stubGlobal("sessionStorage", memoryStore());
    stubFetch('{"key":"sk-or-new"}');
    openPage("");
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "sessionStorage");
  });

  async function startAndReadCallback(): Promise<URL> {
    await startOpenRouterOAuth();
    return new URL(new URL(assigned).searchParams.get("callback_url") ?? "");
  }

  test("exchanges a code whose state matches, once", async () => {
    const callback = await startAndReadCallback();
    expect(callback.searchParams.get("state")?.length).toBeGreaterThanOrEqual(20);
    callback.searchParams.set("code", "abc");
    openPage(callback.search);
    expect(await completeOpenRouterOAuthIfPresent()).toBe("sk-or-new");
    expect(cleanedUrl).toBe("/");
    expect(JSON.parse(requests[0].body)).toMatchObject({ code: "abc", code_challenge_method: "S256" });

    openPage(callback.search);
    await expect(completeOpenRouterOAuthIfPresent()).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  test("refuses a code when no sign-in was started here", async () => {
    openPage("?code=attacker");
    await expect(completeOpenRouterOAuthIfPresent()).rejects.toThrow();
    expect(requests).toHaveLength(0);
    expect(cleanedUrl).toBe("/");
  });

  test.each(["?code=abc", "?code=abc&state=wrong"])("refuses %s during a pending sign-in", async (search) => {
    await startAndReadCallback();
    openPage(search);
    await expect(completeOpenRouterOAuthIfPresent()).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});

describe("streamWebCompletion", () => {
  const image = "data:image/png;base64,aGk=";

  const user = (content: string): WebMessage => ({ id: content, role: "user", content, createdAt: 0 });

  /** Returns the streamed text, followed by how the answer ended. */
  async function run(
    providerId: WebProviderId,
    sse: string,
    messages: WebMessage[] = [user("hi")],
    change: Partial<WebSettings> = {},
  ): Promise<string> {
    if (sse) stubFetch(sse);
    let text = "";
    const settings = { ...defaultWebSettings(), providerId, model: "m", keys: { [providerId]: "k" }, ...change };
    try {
      const end = await streamWebCompletion(
        { id: "t", title: "", messages, createdAt: 0, updatedAt: 0 },
        settings,
        new AbortController().signal,
        { onDelta: (c) => (text += c) },
      );
      return `${text}[${end ?? "complete"}]`;
    } catch (err) {
      return `${text}|${err instanceof Error ? err.message : err}`;
    }
  }

  const openAiEnd = (reason: string) =>
    `data: {"choices":[{"delta":{"content":"par"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"${reason}"}]}\n\ndata: [DONE]\n\n`;
  const anthropicEnd = (reason: string) =>
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"par"}}\n\n' +
    `data: {"type":"message_delta","delta":{"stop_reason":"${reason}"}}\n\ndata: {"type":"message_stop"}\n\n`;

  test.each([
    ["openai", openAiEnd("stop"), "par[complete]"],
    ["openai", openAiEnd("length"), "par[cut-off]"],
    ["deepseek", openAiEnd("insufficient_system_resource"), "par[cut-off]"],
    ["openai", openAiEnd("content_filter"), "par[refused]"],
    ["custom", 'data: {"choices":[{"delta":{"content":"par"}}]}\n\ndata: [DONE]\n\n', "par[complete]"],
    ["openai", 'data: {"choices":[{"delta":{"content":"par"}}]}\n\n', "par[cut-off]"],
    ["anthropic", anthropicEnd("end_turn"), "par[complete]"],
    ["anthropic", anthropicEnd("max_tokens"), "par[cut-off]"],
    ["anthropic", anthropicEnd("refusal"), "par[refused]"],
    ["anthropic", 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"par"}}\n\n', "par[cut-off]"],
  ] as Array<[WebProviderId, string, string]>)("%s says how an answer ended (%#)", async (provider, sse, expected) => {
    expect(await run(provider, sse, undefined, { customBaseUrl: "https://llm.test/v1", customModel: "m" })).toBe(expected);
  });

  test.each(["openai", "anthropic"] as const)("%s is asked to go on with an answer that was cut off", async (provider) => {
    const answer: WebMessage = { id: "a", role: "assistant", content: "half an ans", incomplete: "cut-off", createdAt: 0 };
    await run(provider, openAiEnd("stop"), [user("hi"), answer]);
    const { messages } = JSON.parse(requests[0].body);
    expect(messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(messages[1])).toContain("half an ans");
    expect(JSON.stringify(messages[2])).toContain("Continue");
  });

  test("sends Claude no sampling settings, even when a temperature is set", async () => {
    await run("anthropic", anthropicEnd("end_turn"), undefined, { temperature: 0.3 });
    const body = JSON.parse(requests[0].body);
    expect(Object.keys(body).filter((k) => ["temperature", "top_p", "top_k"].includes(k))).toEqual([]);
    expect(body.max_tokens).toBeGreaterThan(4096);
  });

  test("sends a temperature only when one is set, and does without it when the model refuses", async () => {
    await run("openai", openAiEnd("stop"));
    expect(JSON.parse(requests[0].body)).not.toHaveProperty("temperature");

    requests = [];
    stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      requests.push({ url, body: String(init?.body) });
      return String(init?.body).includes("temperature")
        ? new Response('{"error":{"message":"Unsupported parameter: temperature"}}', { status: 400 })
        : new Response(openAiEnd("stop"));
    });
    expect(await run("openai", "", undefined, { temperature: 0.3 })).toBe("par[complete]");
    expect(JSON.parse(requests[0].body).temperature).toBe(0.3);
    expect(requests).toHaveLength(2);
  });

  test("reports Anthropic mid-stream errors", async () => {
    const sse =
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"par"}}\n\n' +
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';
    expect(await run("anthropic", sse)).toBe("par|Overloaded");
  });

  test.each([
    ['{"error":{"message":"rate limited"}}', "rate limited"],
    ['{"error":"boom"}', "boom"],
  ])("reports OpenAI-compatible mid-stream error %s", async (chunk, message) => {
    const sse = `data: {"choices":[{"delta":{"content":"par"}}]}\n\ndata: ${chunk}\n\n`;
    expect(await run("openai", sse)).toBe(`par|${message}`);
  });

  test("skips malformed chunks and reads a final line without a newline", async () => {
    const sse = 'data: {oops\n: ping\ndata: [DONE]\ndata: {"choices":[{"delta":{"content":"ok"}}]}';
    expect(await run("openai", sse)).toBe("ok[complete]");
  });

  test("sends image and text attachments to Anthropic", async () => {
    await run("anthropic", anthropicEnd("end_turn"), [
      {
        ...user("hi"),
        attachments: [
          { id: "a", name: "p.png", kind: "image", dataUrl: image, size: 2 },
          { id: "b", name: "n.txt", kind: "text", textContent: "note", size: 4 },
        ],
      },
    ]);
    const { messages } = JSON.parse(requests[0].body);
    expect(messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
          { type: "text", text: "hi\n\n--- File: n.txt ---\n```\nnote\n```" },
        ],
      },
    ]);
  });
});

describe("web settings storage", () => {
  test("falls back to defaults on corrupt or malformed data", () => {
    for (const raw of ["{", "null", "[]", '{"providerId":"nope","keys":5,"temperature":"hot"}']) {
      expect(loadWebSettings(memoryStore({ [STORAGE_SETTINGS_KEY]: raw }), memoryStore())).toEqual(
        defaultWebSettings(),
      );
    }
  });

  test("session-only keys leave localStorage and return when switched back", () => {
    const local = memoryStore();
    const session = memoryStore();
    const settings = { ...defaultWebSettings(), keys: { openai: "sk-1" } };
    saveWebSettings(settings, local, session);
    expect(local.getItem(STORAGE_SETTINGS_KEY)).toContain("sk-1");

    saveWebSettings({ ...settings, keyStorage: "session" }, local, session);
    expect(local.getItem(STORAGE_SETTINGS_KEY)).not.toContain("sk-1");
    expect(loadWebSettings(local, session).keys).toEqual({ openai: "sk-1" });
    expect(loadWebSettings(local, memoryStore()).keys).toEqual({});

    saveWebSettings(settings, local, session);
    expect(session.getItem(SESSION_KEYS_KEY)).toBeNull();
    expect(loadWebSettings(local, session).keys).toEqual({ openai: "sk-1" });
  });

  test("preserves per-provider model selections and thinking toggle across saves", () => {
    const local = memoryStore();
    const session = memoryStore();
    const saved: WebSettings = {
      ...defaultWebSettings(),
      providerId: "anthropic",
      model: "claude-sonnet-4-6",
      providerModels: { openai: "gpt-5.4", anthropic: "claude-sonnet-4-6" },
      enableThinking: true,
    };
    saveWebSettings(saved, local, session);
    const loaded = loadWebSettings(local, session);
    expect(loaded.enableThinking).toBe(true);
    expect(loaded.providerModels).toEqual({ openai: "gpt-5.4", anthropic: "claude-sonnet-4-6" });
  });

  test("a tab takes over another tab's new key, and keeps its own when keys are for the session", () => {
    const local = memoryStore();
    const tabA = { ...defaultWebSettings(), keys: { openai: "sk-1" } };
    saveWebSettings({ ...tabA, model: "other", keys: { openai: "sk-1", gemini: "g-2" } }, local, memoryStore());
    expect(followWebSettings(tabA, local, memoryStore())).toMatchObject({
      model: "other",
      keys: { openai: "sk-1", gemini: "g-2" },
    });

    saveWebSettings({ ...tabA, keyStorage: "session", keys: { gemini: "g-3" } }, local, memoryStore());
    expect(followWebSettings(tabA, local, memoryStore())).toMatchObject({ keyStorage: "session", keys: { openai: "sk-1" } });
  });

  test("rejects non-http(s) custom base URLs in validation and streamWebCompletion", async () => {
    expect(isValidHttpUrl("https://api.example.com/v1")).toBe(true);
    expect(isValidHttpUrl("http://127.0.0.1:8080/v1")).toBe(true);
    expect(isValidHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isValidHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isValidHttpUrl("")).toBe(false);

    const badSettings: WebSettings = {
      ...defaultWebSettings(),
      providerId: "custom",
      customBaseUrl: "javascript:alert(1)",
      customModel: "my-model",
    };
    const ac = new AbortController();
    await expect(
      streamWebCompletion(
        { id: "t1", title: "t", messages: [{ id: "m1", role: "user", content: "hi", createdAt: 0 }], createdAt: 0, updatedAt: 0 },
        badSettings,
        ac.signal,
        { onDelta: () => undefined },
      ),
    ).rejects.toThrow(/http/i);
  });
});
