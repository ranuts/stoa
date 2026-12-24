export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebGroundingOutcome {
  query: string;
  contextBlock: string;
  sources: WebSearchResult[];
  provider: "chrome" | "none";
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 6000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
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
 * Fallback stub for `web_search` tool calls when Chrome MCP is not connected.
 * Stoa intentionally avoids brittle HTML/RSS scrapers; live web search runs
 * through official Local Chrome (DevTools MCP) or user-configured MCP servers.
 */
export async function webSearch(_query: string, _limit = 5): Promise<WebSearchResult[]> {
  return [];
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
  recentTurns: Array<{ role: string; content: string }>;
  userText: string;
  hasWorkspace?: boolean;
}): Promise<string | null> {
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
    const contextLines = opts.recentTurns
      .slice(-4)
      .map(
        (m) =>
          `${m.role === "user" ? "User" : "Assistant"}: ${m.content.replace(/\s+/g, " ").slice(0, 120)}`,
      )
      .join("\n");
    const prompt =
      `Today is ${new Date().toISOString().slice(0, 10)}.\n` +
      `Given the conversation below and the user's latest message, output ONLY a concise standalone web search query (<= 12 words, same language as user) to fetch live/current facts. ` +
      `NEVER output shell commands (like ls, pwd, grep). If the message is about local files/projects or does NOT need live web data, output NONE.\n\n` +
      (contextLines ? `Recent conversation:\n${contextLines}\n\n` : "") +
      `Latest user message: ${opts.userText}\nSearch query:`;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
    const res = await fetchWithTimeout(
      `${opts.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: opts.modelId || "local",
          messages: [{ role: "user", content: prompt }],
          max_tokens: 48,
          temperature: 0,
          stream: false,
          chat_template_kwargs: { enable_thinking: false },
        }),
      },
      4500,
    );
    if (!res.ok) return opts.userText;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = (data.choices?.[0]?.message?.content ?? "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .replace(/^["'`\s]+|["'`\s]+$/g, "")
      .split(/\r?\n/)[0]
      .trim();
    if (!raw) return opts.userText;
    if (/^NONE\b/i.test(raw)) return null;
    return raw.slice(0, 100);
  } catch {
    return opts.userText;
  }
}

/**
 * Grounds a query strictly through the connected official Local Chrome MCP channel
 * with post-retrieval relevance filtering.
 */
export async function buildWebGroundingContext(
  rewrittenQuery: string,
  chromeSearch?: (query: string) => Promise<WebSearchResult[]>,
): Promise<WebGroundingOutcome> {
  const effectiveQuery = rewrittenQuery.trim();
  if (!effectiveQuery || !chromeSearch) {
    return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
  }

  try {
    const rawChromeHits = await chromeSearch(effectiveQuery);
    const chromeHits = filterRelevantResults(effectiveQuery, rawChromeHits);
    if (chromeHits.length === 0) {
      return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
    }
    const formatted = chromeHits
      .map((h, i) => `${i + 1}. **${h.title}**\n   ${h.snippet}\n   URL: ${h.url}`)
      .join("\n\n");
    return {
      query: effectiveQuery,
      sources: chromeHits,
      provider: "chrome",
      contextBlock:
        `[Live Chrome Browser Search · ${new Date().toLocaleString()} · Query: "${effectiveQuery}"]\n\n` +
        `${formatted}\n\n` +
        `Answer strictly grounded in these live Chrome search results and cite relevant source links.`,
    };
  } catch {
    return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
  }
}

/**
 * Fetches an explicit user- or tool-specified URL and extracts readable plain text.
 */
export async function fetchWebPage(rawUrl: string, maxChars = 6000): Promise<string> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Only http:// and https:// URLs are supported");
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
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const raw = await res.text();
  const cleaned = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const text = stripTags(cleaned);
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated]` : text;
}
