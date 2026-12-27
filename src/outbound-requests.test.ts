import { expect, test } from "nsh/test";
import pkg from "../package.json";
import { buildChatUrl, streamChat } from "./client";
import { fetchProviderModels } from "./cloud-presets";
import { connectMcpServer, MCP_CLIENT_INFO } from "./mcp";
import {
  applyLocalRagIfLong,
  promptCharBudget,
  retrieveFromDocumentsHybrid,
  type AttachedDocument,
} from "./rag";
import { isCloudVoiceEnabled, prepareCloudSpeechChunks } from "./voice-tts";
import { fetchWebPage, isBlockedSsrfHost, searchViaCloudApi } from "./web";

async function withFetch<T>(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  body: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    handler(input instanceof Request ? input.url : String(input), init)) as typeof fetch;
  try {
    return await body();
  } finally {
    globalThis.fetch = original;
  }
}

test("a versioned base URL keeps its version", async () => {
  const glm = "https://open.bigmodel.cn/api/coding/paas/v4";
  expect(buildChatUrl(glm)).toBe(`${glm}/chat/completions`);
  expect(buildChatUrl(`${glm}/`)).toBe(`${glm}/chat/completions`);
  expect(buildChatUrl("https://x.dev/v1beta")).toBe("https://x.dev/v1beta/chat/completions");
  expect(buildChatUrl("https://api.deepseek.com")).toBe("https://api.deepseek.com/v1/chat/completions");
  const seen: string[] = [];
  await withFetch(
    (url) => {
      seen.push(url);
      return Response.json({ data: [{ id: "glm-4.5" }] });
    },
    () => fetchProviderModels(glm, "k"),
  );
  expect(seen).toEqual([`${glm}/models`]);
});

test("thinking text is shown whichever field the provider streams it in", async () => {
  for (const field of ["reasoning", "reasoning_content"]) {
    let thinking = "";
    await withFetch(
      () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { [field]: "hmm" } }] })}\n\ndata: [DONE]\n`),
      () =>
        streamChat({
          route: "cloud",
          baseUrl: "https://x.dev/v1",
          systemPrompt: "",
          history: [],
          enableThinking: true,
          cachePrompt: false,
          maxTokens: 0,
          temperature: 0,
          signal: new AbortController().signal,
          onDelta: (d) => {
            thinking += d.reasoning ?? "";
          },
        }),
    );
    expect(thinking).toBe("hmm");
  }
});

test("private hosts are blocked in every spelling and public names are not", () => {
  const blocked = [
    "localhost", "localhost.", "app.localhost", "127.0.0.1", "127.0.0.1.", "0.0.0.0", "10.1.2.3",
    "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "[::]", "[::1]", "[::ffff:7f00:1]",
    "[::ffff:127.0.0.1]", "[::127.0.0.1]", "[64:ff9b::a00:1]", "[2002:7f00:1::]", "[fd00::1]", "[fc00::1]",
    "[fe80::1]", "[febf::1]", "[ff02::1]", "router", "nas.local", "metadata.google.internal",
    "127.0.0.1.nip.io", "10-0-0-1.sslip.io", "localtest.me", "a.localtest.me.", "",
  ];
  expect(blocked.filter((h) => !isBlockedSsrfHost(h))).toEqual([]);
  const open = [
    "fda.gov", "www.fcbarcelona.com", "fc2.com", "fd.io", "fe80.com", "example.com.", "8.8.8.8",
    "172.32.0.1", "[2606:4700::1111]", "[::ffff:808:808]", "notlocaltest.me",
  ];
  expect(open.filter((h) => isBlockedSsrfHost(h))).toEqual([]);
});

test("a redirect to a private address is refused before it is requested", async () => {
  const seen: string[] = [];
  await withFetch(
    (url) => {
      seen.push(url);
      return new Response(null, { status: 302, headers: { location: "http://[::ffff:127.0.0.1]:8080/x" } });
    },
    async () => {
      await expect(fetchWebPage("https://example.com/a")).rejects.toThrow(/redirect.*SSRF/i);
    },
  );
  expect(seen).toEqual(["https://example.com/a"]);
});

test("relative redirects are followed, loops end, and large bodies are cut", async () => {
  const page = await withFetch(
    (url) =>
      url.endsWith("/a")
        ? new Response(null, { status: 301, headers: { location: "/b" } })
        : new Response("<p>hello</p>"),
    () => fetchWebPage("https://example.com/a"),
  );
  expect(page).toContain("hello");

  let requests = 0;
  await withFetch(
    () => {
      requests++;
      return new Response(null, { status: 302, headers: { location: "/a" } });
    },
    async () => {
      await expect(fetchWebPage("https://example.com/a")).rejects.toThrow(/Too many redirects/);
    },
  );
  expect(requests).toBe(6);

  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 256 * 1024;
      controller.enqueue(new Uint8Array(256 * 1024).fill(97));
    },
  });
  const cut = await withFetch(() => new Response(endless), () => fetchWebPage("https://example.com/big", 100));
  expect(cut).toContain("[truncated]");
  expect(sent).toBeLessThan(5 * 1024 * 1024);
});

test("a big page gives its main text without holding up the app", async () => {
  const noise = "var a = '<div>not text</div>'; ".repeat(25_000);
  const html =
    `<html><head><title>Tide tables</title><style>${".a>.b{color:red}".repeat(20_000)}</style>` +
    `<SCRIPT type="module">${noise}</SCRIPT></head><body><!-- <p>old</p> -->` +
    `<img src="data:image/png;base64,${"QUJD".repeat(20_000)}">` +
    `<h1>High water at noon</h1><p>${"The harbour floods twice a day. ".repeat(40_000)}</p></body></html>`;
  const from = Date.now();
  const text = await withFetch(() => new Response(html), () => fetchWebPage("https://example.com/tides"));
  expect(Date.now() - from).toBeLessThan(1000);
  expect(text.startsWith("Tide tables High water at noon The harbour floods")).toBe(true);
  expect(text).toContain("[truncated]");
  expect(text).not.toContain("not text");
  expect(text).not.toContain("QUJD");
});

test("a page made of little but tags is read to its end in good time", async () => {
  const html = `<p>Start &amp; stop</p>${"<div class='x>y'></div>".repeat(80_000)}<p>End</p>`;
  const from = Date.now();
  const text = await withFetch(() => new Response(html), () => fetchWebPage("https://example.com/tags"));
  expect(Date.now() - from).toBeLessThan(1500);
  expect(text).toBe("Start & stop End");
  const open = "<p>Seen</p><!-- never closed <p>hidden</p>";
  expect(await withFetch(() => new Response(open), () => fetchWebPage("https://example.com/open"))).toBe("Seen");
});

test("a response whose body stalls can still be stopped", async () => {
  const abort = new AbortController();
  const stalled = new ReadableStream<Uint8Array>({ start: () => undefined });
  await withFetch(() => new Response(stalled), async () => {
    const search = searchViaCloudApi({ provider: "tavily", apiKey: "k" }, "weather", 5, abort.signal);
    setTimeout(() => abort.abort(), 10);
    await expect(search).rejects.toThrow(/Aborted/);
  });
});

const filler = "General architecture notes about frontend rendering. ";

test("a long prompt is only shortened over its budget and keeps its start, end and needle", () => {
  const prompt =
    `RULE: answer in French.\n${filler.repeat(120)}\n` +
    `The x2t-wasm bundle size is 6.6 MB after brotli.\n${filler.repeat(120)}\nWhat is the x2t-wasm bundle size?`;
  expect(applyLocalRagIfLong(prompt).prompt).toBe(prompt);
  expect(applyLocalRagIfLong(prompt, prompt.length).compacted).toBe(false);

  const cut = applyLocalRagIfLong(prompt, 4500);
  expect(cut.compacted).toBe(true);
  expect(cut.prompt.length).toBeLessThan(4501);
  expect(cut.prompt.startsWith("RULE: answer in French.")).toBe(true);
  expect(cut.prompt.endsWith("What is the x2t-wasm bundle size?")).toBe(true);
  expect(cut.prompt).toContain("6.6 MB");
  expect(cut.prompt).toContain("was shortened");

  const order = Array.from(cut.prompt.matchAll(/\[Excerpt (\d+)\//g)).map((m) => Number(m[1]));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(promptCharBudget(128_000, "你好".repeat(50))).toBeLessThan(promptCharBudget(128_000, "hello"));
  expect(promptCharBudget(32_000, "4821,9073\n".repeat(50))).toBeLessThan(25_000);
});

function docOf(id: string, words: string[]): AttachedDocument {
  const text = words.map((w) => `# ${w}\n${`${w} text. `.repeat(45)}`).join("\n\n");
  return { id, name: `${id}.md`, text, chars: text.length };
}

/** An embeddings server that fails after `okBatches` batches and counts the texts it embedded. */
function embeddingServer(okBatches: number, vectorOf: (text: string) => number[] = () => [1, 0]) {
  const state = { batches: 0, embedded: 0 };
  const handler = (_url: string, init?: RequestInit) => {
    if (++state.batches > okBatches) return new Response("busy", { status: 503 });
    const { input } = JSON.parse(String(init?.body)) as { input: string[] };
    state.embedded += input.length;
    return Response.json({ data: input.map((t) => ({ embedding: vectorOf(t) })) });
  };
  return { state, handler };
}

const embedding = (model: string) => ({ baseUrl: "http://127.0.0.1:9", model });

test("embeddings finished before a failed batch are not requested again", async () => {
  const doc = docOf("partial", Array.from({ length: 120 }, (_, i) => `word${i}`));
  const failing = embeddingServer(2);
  const first = await withFetch(failing.handler, () =>
    retrieveFromDocumentsHybrid([doc], "word7", 3, embedding("m1")),
  );
  expect(first.mode).toBe("bm25");
  const working = embeddingServer(Infinity);
  const second = await withFetch(working.handler, () =>
    retrieveFromDocumentsHybrid([doc], "word7", 3, embedding("m1")),
  );
  expect(second.mode).toBe("hybrid");
  // Each call embeds the query once; the 95 chunks of the first two batches are reused.
  expect(working.state.embedded).toBe(second.totalChunks - 95 + 1);
});

test("documents with more than 2048 chunks stay cached between questions", async () => {
  const docs = Array.from({ length: 5 }, (_, d) =>
    docOf(`big${d}`, Array.from({ length: 450 }, (_, i) => `w${d}x${i}`)),
  );
  const server = embeddingServer(Infinity);
  const first = await withFetch(server.handler, () =>
    retrieveFromDocumentsHybrid(docs, "w1x1", 3, embedding("m2")),
  );
  expect(first.totalChunks).toBeGreaterThan(2048);
  const before = server.state.embedded;
  await withFetch(server.handler, () => retrieveFromDocumentsHybrid(docs, "w2x2", 3, embedding("m2")));
  expect(server.state.embedded - before).toBe(1);
});

test("chunks without any query word do not outrank the semantic match", async () => {
  const doc = docOf("sem", ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]);
  const server = embeddingServer(Infinity, (t) => (t === "zulu" || t.includes("foxtrot") ? [1, 0] : [0, 1]));
  const res = await withFetch(server.handler, () =>
    retrieveFromDocumentsHybrid([doc], "zulu", 1, embedding("m3")),
  );
  expect(res.contextBlock).toContain("foxtrot");
});

test("the online voice is off by default and never receives secrets", () => {
  expect(isCloudVoiceEnabled()).toBe(false);
  const key = `sk-proj-${"a1B2".repeat(10)}`;
  const spoken = prepareCloudSpeechChunks(`Your key is ${key}. Keep it safe.`, "en").join(" ");
  expect(spoken).not.toContain("a1B2a1B2");
  expect(spoken).toContain("Keep it safe");
});

test("MCP servers see the app's real version", () => {
  expect(MCP_CLIENT_INFO.version).toBe(pkg.version);
});

test("an MCP token follows redirects on its own server and never to another", async () => {
  const seen: string[] = [];
  const redirects: Record<string, string> = {
    "https://a.test/mcp": "/mcp/",
    "https://b.test/mcp": "https://evil.test/",
  };
  await withFetch(
    (url, init) => {
      seen.push(`${url} ${new Headers(init?.headers).get("authorization")}`);
      const location = redirects[url];
      if (location) return new Response("", { status: 307, headers: { location } });
      return Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
    },
    async () => {
      await connectMcpServer("https://a.test/mcp", "t");
      await expect(connectMcpServer("https://b.test/mcp", "t")).rejects.toThrow("another server");
    },
  );
  expect(seen[1]).toBe("https://a.test/mcp/ Bearer t");
  expect(seen.some((s) => s.includes("evil"))).toBe(false);
});
