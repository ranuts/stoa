import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  completeOpenRouterOAuthIfPresent,
  defaultWebSettings,
  startOpenRouterOAuth,
  streamWebCompletion,
  type WebMessage,
  type WebProviderId,
} from "./web-providers";
import { SESSION_KEYS_KEY, STORAGE_SETTINGS_KEY, loadWebSettings, saveWebSettings } from "./web-settings";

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

  async function run(providerId: WebProviderId, sse: string, message: Partial<WebMessage> = {}): Promise<string> {
    stubFetch(sse);
    let text = "";
    const settings = { ...defaultWebSettings(), providerId, model: "m", keys: { [providerId]: "k" } };
    const user: WebMessage = { id: "1", role: "user", content: "hi", createdAt: 0, ...message };
    try {
      await streamWebCompletion(
        { id: "t", title: "", messages: [user], createdAt: 0, updatedAt: 0 },
        settings,
        new AbortController().signal,
        { onDelta: (c) => (text += c), onDone: () => (text += "[done]") },
      );
    } catch (err) {
      return `${text}|${err instanceof Error ? err.message : err}`;
    }
    return text;
  }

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
    expect(await run("openai", sse)).toBe("ok[done]");
  });

  test("sends image and text attachments to Anthropic", async () => {
    await run("anthropic", "", {
      attachments: [
        { id: "a", name: "p.png", kind: "image", dataUrl: image, size: 2 },
        { id: "b", name: "n.txt", kind: "text", textContent: "note", size: 4 },
      ],
    });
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
  test("migrates a saved relay setup to direct mode and deletes its token", () => {
    const local = memoryStore({
      [STORAGE_SETTINGS_KEY]: JSON.stringify({
        mode: "relay",
        relayUrl: "https://relay.test/room/x",
        relayToken: "secret-token",
        relayName: "Mac",
        providerId: "openai",
        model: "gpt-4o",
        keys: { openai: "sk-1" },
        temperature: 0.3,
      }),
    });
    const settings = loadWebSettings(local, memoryStore());
    expect(settings).toEqual({
      ...defaultWebSettings(),
      providerId: "openai",
      model: "gpt-4o",
      keys: { openai: "sk-1" },
      temperature: 0.3,
    });
    const stored = local.getItem(STORAGE_SETTINGS_KEY) ?? "";
    expect(stored).not.toContain("relay");
    expect(stored).not.toContain("secret-token");
  });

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
});
