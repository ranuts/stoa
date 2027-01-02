import { stripHtmlToText, stripTags as stripXmlTags } from "ranlexer/stream";
import { buildChatUrl, isAnthropicEndpoint } from "./inference/client";
import { maskSecretsForCloud } from "./secret-mask";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type SearchApiProvider = "none" | "tavily" | "brave";

export interface CloudSearchConfig {
  provider: SearchApiProvider;
  apiKey: string;
}

export interface WebGroundingOutcome {
  query: string;
  contextBlock: string;
  sources: WebSearchResult[];
  provider: "chrome" | "tavily" | "brave" | "none";
}

interface FetchedText {
  res: Response;
  text: string;
  /** The body was longer than the byte limit and was cut. */
  truncated: boolean;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

async function readBodyCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: await res.text(), truncated: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done || !value) return { text: text + decoder.decode(), truncated: false };
    const room = maxBytes - received;
    if (value.length > room) {
      text += decoder.decode(value.subarray(0, room));
      void reader.cancel().catch(() => undefined);
      return { text, truncated: true };
    }
    received += value.length;
    text += decoder.decode(value, { stream: true });
  }
}

/** Fetches a URL and reads its body; `timeoutMs` covers both, `maxBytes` caps the body. */
async function fetchText(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number,
  parentSignal?: AbortSignal,
): Promise<FetchedText> {
  const ctrl = new AbortController();
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      ctrl.abort();
      reject(new Error(parentSignal?.aborted ? "Aborted" : `Timed out after ${timeoutMs}ms`));
    };
  });
  const timer = setTimeout(onAbort, timeoutMs);
  if (parentSignal?.aborted) onAbort();
  else parentSignal?.addEventListener("abort", onAbort, { once: true });
  const request = (async () => {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    return { res, ...(await readBodyCapped(res, maxBytes)) };
  })();
  try {
    return await Promise.race([request, aborted]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onAbort);
    // When the timeout won, the request rejects later with nobody listening.
    request.catch(() => undefined);
  }
}

const CJK_STOPWORDS = new Set([
  "怎么", "什么", "如何", "多少", "哪里", "哪些", "这个", "那个", "一下", "可以",
  "今天", "现在", "今年", "最近", "最新", "怎么样", "好不好", "有没有", "是否",
]);

function extractRelevanceTerms(query: string): string[] {
  const terms = new Set<string>();
  const lower = query.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9]{2,}/g)) {
    terms.add(m[0]);
  }
  for (const m of query.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const seg = m[0];
    for (let i = 0; i < seg.length - 1; i++) {
      const bg = seg.slice(i, i + 2);
      if (!CJK_STOPWORDS.has(bg)) terms.add(bg);
    }
  }
  return Array.from(terms);
}

/**
 * Post-retrieval relevance gate: drops unrelated or anti-bot poisoned results
 * before they can enter the LLM prompt.
 */
export function filterRelevantResults(
  query: string,
  results: WebSearchResult[],
): WebSearchResult[] {
  const terms = extractRelevanceTerms(query);
  if (terms.length === 0) return results;
  return results
    .map((r) => {
      const haystack = `${r.title} ${r.snippet}`.toLowerCase();
      let hits = 0;
      for (const term of terms) {
        if (haystack.includes(term)) hits++;
      }
      return { r, hits };
    })
    .filter((item) => item.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .map((item) => item.r);
}

/**
 * Uses the active local/cloud LLM (tiny non-thinking 48-token call) to decide
 * whether a prompt needs live web search ("NONE" for local workspace, coding,
 * or self-contained edits) and rewrite follow-ups into a standalone query.
 */
export async function rewriteSearchQuery(opts: {
  baseUrl: string;
  apiKey?: string;
  modelId?: string;
  route?: "local" | "cloud";
  signal?: AbortSignal;
  recentTurns: Array<{ role: string; content: string }>;
  userText: string;
  hasWorkspace?: boolean;
}): Promise<string | null> {
  if (opts.signal?.aborted) return null;
  const t = opts.userText.trim();
  if (
    /(当前|这个)?(目录|项目|仓库|文件夹|工作区|代码|文件|工程)|本地文件|读一下|列出|分析.*(目录|项目|代码|文件)|\b(ls|pwd|cat|grep|git|npm|cargo)\b|@[\w.-]+/i.test(
      t,
    )
  ) {
    return null;
  }

  const needsLiveSignals =
    /(天气|气温|股市|大盘|A股|港股|美股|新闻|最新|今天|现在|今年|价格|汇率|发布|官网|搜索|搜一下|查一下|联网|怎么买|多少钱|排名|比分|怎么样|好不好|评价|攻略|地址|weather|stock|news|latest|today|price|search|http)/i;
  const recentText = opts.recentTurns.slice(-2).map((m) => m.content).join(" ");
  const isShortFollowUp = t.length <= 10 && needsLiveSignals.test(recentText);
  if (!needsLiveSignals.test(t) && !isShortFollowUp) {
    return null;
  }

  if (opts.baseUrl.trim().toLowerCase().startsWith("cli://")) {
    return null;
  }
  if (isAnthropicEndpoint(opts.baseUrl)) {
    return maskSecretsForCloud(t).text;
  }
  // Standalone queries without conversation history or anaphora do not need a slow LLM rewrite round-trip
  const needsContextResolution =
    opts.recentTurns.length > 0 &&
    (isShortFollowUp ||
      /(它|他|她|这[个些里次]|那[个些里次]|上面|刚才|刚刚|前面|继续|再查|同上|\b(it|its|they|them|this|that|these|those|above|earlier|previous|same)\b)/i.test(
        t,
      ));
  if (!needsContextResolution && t.length <= 120) {
    return maskSecretsForCloud(t).text;
  }

  try {
    const safeText = (s: string) => (opts.route === "cloud" ? maskSecretsForCloud(s).text : s);
    const contextLines = opts.recentTurns
      .slice(-4)
      .map(
        (m) =>
          `${m.role === "user" ? "User" : "Assistant"}: ${safeText(m.content).replace(/\s+/g, " ").slice(0, 120)}`,
      )
      .join("\n");
    const prompt =
      `Today is ${new Date().toISOString().slice(0, 10)}.\n` +
      `Given the conversation below and the user's latest message, output ONLY a concise standalone web search query (<= 12 words, same language as user) to fetch live/current facts. ` +
      `NEVER output shell commands (like ls, pwd, grep). If the message is about local files/projects or does NOT need live web data, output NONE.\n\n` +
      (contextLines ? `Recent conversation:\n${contextLines}\n\n` : "") +
      `Latest user message: ${safeText(opts.userText)}\nSearch query:`;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
    const bodyPayload: Record<string, unknown> = {
      model: opts.modelId || "local",
      messages: [{ role: "user", content: prompt }],
      stream: false,
    };
    // Keep auxiliary local rewrite out of slot-0 KV cache so the thread's prefix is never evicted
    if (opts.route !== "cloud") {
      bodyPayload.cache_prompt = false;
      bodyPayload.max_tokens = 48;
      bodyPayload.temperature = 0;
      bodyPayload.chat_template_kwargs = { enable_thinking: false };
    }
    const { res, text: body } = await fetchText(
      buildChatUrl(opts.baseUrl),
      {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
      },
      opts.route === "cloud" ? 2500 : 4500,
      MAX_BODY_BYTES,
      opts.signal,
    );
    const maskedFallback = () => maskSecretsForCloud(opts.userText).text;
    if (!res.ok) return maskedFallback();
    const data = JSON.parse(body) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = stripXmlTags(
      data.choices?.[0]?.message?.content ?? "",
      ["think"],
      { respectCodeFences: false, stripUnclosed: true },
    )
      .trim()
      .split("\n")[0]
      .replace(/^["'`\s]+|["'`\s]+$/g, "")
      .trim();
    if (!raw) return maskedFallback();
    if (/^NONE\b/i.test(raw)) return null;
    return maskSecretsForCloud(raw.slice(0, 100)).text;
  } catch {
    return maskSecretsForCloud(opts.userText).text;
  }
}

/**
 * Queries an official Cloud Search API (Tavily or Brave Search) using a
 * Keychain-stored API key — zero macOS Full Disk Access or Chrome needed.
 */
export async function searchViaCloudApi(
  config: CloudSearchConfig,
  query: string,
  limit = 5,
  signal?: AbortSignal,
): Promise<WebSearchResult[]> {
  const key = config.apiKey.trim();
  const q = maskSecretsForCloud(query.trim()).text;
  if (!key || !q || config.provider === "none") return [];

  if (config.provider === "tavily") {
    const { res, text: body } = await fetchText(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: key,
          query: q,
          max_results: limit,
          search_depth: "basic",
        }),
      },
      8000,
      MAX_BODY_BYTES,
      signal,
    );
    if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
    const data = JSON.parse(body) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => Boolean(r.url && r.title))
      .slice(0, limit)
      .map((r) => ({
        title: String(r.title ?? "").trim(),
        url: String(r.url ?? "").trim(),
        snippet: String(r.content ?? "").trim().slice(0, 320),
      }));
  }

  if (config.provider === "brave") {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${limit}`;
    const { res, text: body } = await fetchText(
      url,
      {
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": key,
        },
      },
      8000,
      MAX_BODY_BYTES,
      signal,
    );
    if (!res.ok) throw new Error(`Brave Search HTTP ${res.status}`);
    const data = JSON.parse(body) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };
    return (data.web?.results ?? [])
      .filter((r) => Boolean(r.url && r.title))
      .slice(0, limit)
      .map((r) => ({
        title: String(r.title ?? "").trim(),
        url: String(r.url ?? "").trim(),
        snippet: String(r.description ?? "").trim().slice(0, 320),
      }));
  }

  return [];
}

/**
 * Grounds a query through the connected official Local Chrome MCP channel or
 * an optional Keychain-configured Cloud Search API (Tavily / Brave), with
 * post-retrieval relevance filtering.
 */
export async function buildWebGroundingContext(
  rewrittenQuery: string,
  chromeSearch?: (query: string) => Promise<WebSearchResult[]>,
  cloudSearch?: CloudSearchConfig,
  signal?: AbortSignal,
): Promise<WebGroundingOutcome> {
  const effectiveQuery = rewrittenQuery.trim();
  const hasCloud = Boolean(
    cloudSearch && cloudSearch.provider !== "none" && cloudSearch.apiKey.trim().length > 0,
  );
  if (!effectiveQuery || (!chromeSearch && !hasCloud)) {
    return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
  }

  const formatOutcome = (
    hits: WebSearchResult[],
    provider: "chrome" | "tavily" | "brave",
  ): WebGroundingOutcome => {
    const label =
      provider === "chrome"
        ? "Live Chrome Browser Search"
        : provider === "tavily"
          ? "Live Tavily Search"
          : "Live Brave Search";
    const formatted = hits
      .map((h, i) => `${i + 1}. **${h.title}**\n   ${h.snippet}\n   URL: ${h.url}`)
      .join("\n\n");
    return {
      query: effectiveQuery,
      sources: hits,
      provider,
      contextBlock:
        `[${label} · ${new Date().toLocaleString()} · Query: "${effectiveQuery}"]\n\n` +
        `${formatted}\n\n` +
        `Answer strictly grounded in these live search results and cite relevant source links.`,
    };
  };

  if (chromeSearch) {
    try {
      const rawChromeHits = await chromeSearch(effectiveQuery);
      const chromeHits = filterRelevantResults(effectiveQuery, rawChromeHits);
      if (chromeHits.length > 0) {
        return formatOutcome(chromeHits, "chrome");
      }
    } catch {
      // Fall through to Cloud Search API if configured
    }
  }

  if (hasCloud && cloudSearch && cloudSearch.provider !== "none") {
    try {
      const rawApiHits = await searchViaCloudApi(cloudSearch, effectiveQuery, 5, signal);
      const apiHits = filterRelevantResults(effectiveQuery, rawApiHits);
      if (apiHits.length > 0) {
        return formatOutcome(apiHits, cloudSearch.provider);
      }
    } catch {
      // Fall through to offline
    }
  }

  return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
}

function isPrivateIpv4([a, b, c]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 || // multicast, reserved, broadcast
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? nums : null;
}

/** Expands an IPv6 literal (without brackets) to its eight 16-bit groups. */
function parseIpv6(host: string): number[] | null {
  let text = host.split("%")[0];
  const lastColon = text.lastIndexOf(":");
  if (text.includes(".")) {
    const v4 = parseIpv4(text.slice(lastColon + 1));
    if (!v4) return null;
    const hex = (hi: number, lo: number) => ((hi << 8) | lo).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hex(v4[0], v4[1])}:${hex(v4[2], v4[3])}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const [head, tail] = halves.map((h) => (h ? h.split(":") : []));
  const missing = 8 - head.length - (tail?.length ?? 0);
  if (tail ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...(tail ?? [])];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function isPrivateIpv6(g: number[]): boolean {
  const v4At = (i: number) => isPrivateIpv4([g[i] >> 8, g[i] & 255, g[i + 1] >> 8, g[i + 1] & 255]);
  const zeroUntil = (n: number) => g.slice(0, n).every((x) => x === 0);
  // `::`, `::1` and IPv4-compatible, then IPv4-mapped and IPv4-translated addresses.
  if (zeroUntil(6)) return g[6] === 0 || v4At(6);
  if (zeroUntil(5) && g[5] === 0xffff) return v4At(6);
  if (zeroUntil(4) && g[4] === 0xffff && g[5] === 0) return v4At(6);
  // NAT64 and 6to4 embed the IPv4 address they reach.
  if (g[0] === 0x64 && g[1] === 0xff9b) return g[2] !== 0 || v4At(6);
  if (g[0] === 0x2002) return v4At(1);
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  return (
    (g[0] & 0xfe00) === 0xfc00 || // fc00::/7
    (g[0] & 0xff80) === 0xfe80 || // fe80::/10 and fec0::/10
    (g[0] & 0xff00) === 0xff00 // multicast
  );
}

/** Names that never belong to a public site. */
const PRIVATE_NAME_SUFFIXES = ["localhost", "local", "internal", "intranet", "lan", "home.arpa"];

/** Public DNS services whose names resolve to loopback or to an address in the name. */
const WILDCARD_DNS_SUFFIXES = [
  "nip.io", "sslip.io", "xip.io", "backname.io", "localtest.me", "lvh.me", "vcap.me",
  "lacolhost.com", "local.gd", "localho.st", "traefik.me",
];

/**
 * Whether a URL host is loopback, private or link-local. NSH has no DNS lookup, so
 * a public name whose record points at a private address is not detected.
 */
export function isBlockedSsrfHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!h) return true;
  if (h.startsWith("[") || h.includes(":")) {
    const v6 = parseIpv6(h.replace(/^\[|\]$/g, ""));
    return !v6 || isPrivateIpv6(v6);
  }
  const v4 = parseIpv4(h);
  if (v4) return isPrivateIpv4(v4);
  // A single label resolves through the local network's search domain.
  if (!h.includes(".")) return true;
  return [...PRIVATE_NAME_SUFFIXES, ...WILDCARD_DNS_SUFFIXES].some((d) => h === d || h.endsWith(`.${d}`));
}

const PAGE_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function parsePublicUrl(raw: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported");
  }
  if (isBlockedSsrfHost(url.hostname)) {
    throw new Error(
      base
        ? "Blocked redirect to private/loopback URL (SSRF protection)"
        : "Blocked private/loopback URL (SSRF protection)",
    );
  }
  return url;
}

const HIDDEN_BLOCKS = ["<!--", "<script", "<style", "<noscript", "<svg"];
const TAG = /<(?:[^"'>]|"[^"]*"|'[^']*')*>/g;
const PARSE_STEP = 16_000;

/** Where to stop parsing so that no tag or word is cut in two. */
function stepEnd(html: string, from: number): number {
  const wanted = from + PARSE_STEP;
  if (wanted >= html.length) return html.length;
  const tag = html.lastIndexOf("<", wanted);
  if (tag > from) return tag;
  // A tag longer than a step, such as a picture written into the page
  const close = tag === from ? html.indexOf(">", from) : from;
  if (close < 0) return html.length;
  if (close >= wanted) return close + 1;
  const space = html.lastIndexOf(" ", wanted);
  return space > close ? space : wanted;
}

/** Where the block that opens at `at` ends; one that is never closed takes the rest of the page. */
function hiddenEnd(html: string, at: number, opener: string): number {
  if (opener === "<!--") {
    const close = html.indexOf("-->", at);
    return close < 0 ? html.length : close + 3;
  }
  const name = html.slice(at + 1, at + opener.length);
  const close = [name, name.toLowerCase(), name.toUpperCase()]
    .map((n) => html.indexOf(`</${n}`, at))
    .find((i) => i >= 0);
  return close === undefined ? html.length : html.indexOf(">", close) + 1 || html.length;
}

/**
 * The text of a page, read only as far as `maxChars` needs. A pattern that finds nothing in a whole
 * page takes seconds to say so, hence the short steps.
 */
function pageText(html: string, maxChars: number): { text: string; complete: boolean } {
  let text = "";
  let pos = 0;
  while (pos < html.length && text.length <= maxChars) {
    let part = html.slice(pos, stepEnd(html, pos));
    const lower = part.toLowerCase();
    const [hidden] = HIDDEN_BLOCKS.map((opener) => ({ opener, at: lower.indexOf(opener) }))
      .filter((h) => h.at >= 0)
      .sort((x, y) => x.at - y.at);
    if (hidden) part = part.slice(0, hidden.at);
    // stripHtmlToText goes character by character, so it only gets what the native calls leave over
    const words = stripHtmlToText(part.replace(TAG, " ").replace(/\s+/g, " "));
    if (words) text = text ? `${text} ${words}` : words;
    pos += part.length;
    if (hidden) pos = hiddenEnd(html, pos, hidden.opener);
  }
  return { text, complete: pos >= html.length };
}

/**
 * Fetches an explicit user- or tool-specified URL and extracts readable plain text.
 * Every hop, redirects included, is checked before its request is sent.
 */
export async function fetchWebPage(rawUrl: string, maxChars = 6000): Promise<string> {
  if (!/^https?:\/\//i.test(rawUrl.trim())) {
    throw new Error("Only http:// and https:// URLs are supported");
  }
  let url = parsePublicUrl(rawUrl.trim());
  const deadline = Date.now() + PAGE_TIMEOUT_MS;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { res, text: raw, truncated } = await fetchText(
      url.href,
      {
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "text/html,application/json,text/plain,*/*",
        },
      },
      Math.max(1, deadline - Date.now()),
      MAX_BODY_BYTES,
    );
    const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null;
    if (location) {
      url = parsePublicUrl(location, url);
      continue;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url.href}`);
    }
    const { text, complete } = pageText(raw, maxChars);
    if (text.length > maxChars) return `${text.slice(0, maxChars)}\n…[truncated]`;
    return truncated || !complete ? `${text}\n…[truncated]` : text;
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
}
