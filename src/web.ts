import { stripHtmlToText, stripTags as stripXmlTags } from "ranlexer/stream";
import { buildChatUrl, isAnthropicEndpoint } from "./client";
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

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 6000,
  parentSignal?: AbortSignal,
): Promise<Response> {
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (parentSignal) {
    if (parentSignal.aborted) ctrl.abort();
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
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
  if (isAnthropicEndpoint(opts.baseUrl) || opts.baseUrl.trim().toLowerCase().startsWith("cli://")) {
    return opts.userText;
  }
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
      max_tokens: 48,
      temperature: 0,
      stream: false,
    };
    if (opts.route !== "cloud") {
      bodyPayload.chat_template_kwargs = { enable_thinking: false };
    }
    const res = await fetchWithTimeout(
      buildChatUrl(opts.baseUrl),
      {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
      },
      4500,
      opts.signal,
    );
    if (!res.ok) return opts.userText;
    const data = (await res.json()) as {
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
    if (!raw) return opts.userText;
    if (/^NONE\b/i.test(raw)) return null;
    return raw.slice(0, 100);
  } catch {
    return opts.userText;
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
    const res = await fetchWithTimeout(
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
      signal,
    );
    if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
    const data = (await res.json()) as {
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
    const res = await fetchWithTimeout(
      url,
      {
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": key,
        },
      },
      8000,
      signal,
    );
    if (!res.ok) throw new Error(`Brave Search HTTP ${res.status}`);
    const data = (await res.json()) as {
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

function isBlockedSsrfHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0") {
    return true;
  }
  if (h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("::ffff:")) {
    return true;
  }
  const parts = h.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const [a, b] = parts.map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Fetches an explicit user- or tool-specified URL and extracts readable plain text.
 * Blocks loopback, RFC1918, and cloud metadata IP ranges to prevent SSRF.
 */
export async function fetchWebPage(rawUrl: string, maxChars = 6000): Promise<string> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Only http:// and https:// URLs are supported");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid URL");
  }
  if (isBlockedSsrfHost(parsed.hostname)) {
    throw new Error("Blocked private/loopback URL (SSRF protection)");
  }
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/json,text/plain,*/*",
      },
    },
    8000,
  );
  if (res.url) {
    try {
      const finalUrl = new URL(res.url);
      if (isBlockedSsrfHost(finalUrl.hostname)) {
        throw new Error("Blocked redirect to private/loopback URL (SSRF protection)");
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("SSRF")) throw err;
    }
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const raw = await res.text();
  const text = stripHtmlToText(raw);
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated]` : text;
}
