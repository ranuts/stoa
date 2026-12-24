export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebGroundingOutcome {
  query: string;
  contextBlock: string;
  sources: WebSearchResult[];
  provider: "weather" | "market" | "chrome" | "wiki" | "none";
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

const WEATHER_CODE_ZH: Record<number, string> = {
  0: "晴朗",
  1: "大部晴朗",
  2: "局部多云",
  3: "阴天",
  45: "雾",
  48: "冻雾",
  51: "小毛毛雨",
  53: "毛毛雨",
  55: "强毛毛雨",
  61: "小雨",
  63: "中雨",
  65: "大雨",
  71: "小雪",
  73: "中雪",
  75: "大雪",
  80: "阵雨",
  81: "中阵雨",
  82: "强阵雨",
  95: "雷阵雨",
};

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fast-path real-time weather lookup via Open-Meteo (zero API key, globally
 * accessible including mainland China, sub-second response).
 */
export async function fetchLiveWeather(cityQuery: string): Promise<WebSearchResult | null> {
  const cleaned = cityQuery
    .replace(/(今天|现在|当前|实时|明天|未来|的|天气|气温|温度|怎么样|如何|查询|一下|weather|in|today|current|now|\?|？|。|!|！)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const city = cleaned.split(/\s+/)[0] || cityQuery.trim();
  if (!city || city.length > 32) return null;

  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
    const geoRes = await fetchWithTimeout(geoUrl, {}, 5000);
    if (!geoRes.ok) return null;
    const geo = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; admin1?: string; latitude: number; longitude: number; timezone?: string }>;
    };
    const place = geo.results?.[0];
    if (!place) return null;

    const wxUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
      `&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=2`;
    const wxRes = await fetchWithTimeout(wxUrl, {}, 5000);
    if (!wxRes.ok) return null;
    const wx = (await wxRes.json()) as {
      current?: {
        time?: string;
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
      };
    };
    const cur = wx.current;
    if (!cur || cur.temperature_2m === undefined) return null;
    const cond = WEATHER_CODE_ZH[cur.weather_code ?? -1] ?? `WMO ${cur.weather_code ?? ""}`;
    const hi = wx.daily?.temperature_2m_max?.[0];
    const lo = wx.daily?.temperature_2m_min?.[0];
    const range = hi !== undefined && lo !== undefined ? `，今日气温 ${lo}°C ~ ${hi}°C` : "";
    const locationLabel = [place.name, place.admin1, place.country].filter(Boolean).join(" · ");
    return {
      title: `${locationLabel} 实时天气 (${cur.time ?? new Date().toISOString()})`,
      url: `https://open-meteo.com/en/docs`,
      snippet: `当前温度 ${cur.temperature_2m}°C（体感 ${cur.apparent_temperature ?? cur.temperature_2m}°C），${cond}，湿度 ${cur.relative_humidity_2m ?? "-"}%，风速 ${cur.wind_speed_10m ?? "-"} km/h${range}。`,
    };
  } catch {
    return null;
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
  const scored = results
    .map((r) => {
      const haystack = `${r.title} ${r.snippet}`.toLowerCase();
      let hits = 0;
      for (const term of terms) {
        if (haystack.includes(term)) hits++;
      }
      return { r, hits };
    })
    .filter((item) => item.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  return scored.map((item) => item.r);
}

/**
 * Official MediaWiki JSON API search (zero API key, zero HTML scraping, never poisoned).
 */
async function searchWikipediaApi(query: string, limit: number): Promise<WebSearchResult[]> {
  const isZh = /[\u4e00-\u9fff]/.test(query);
  const host = isZh ? "zh.wikipedia.org" : "en.wikipedia.org";
  const cleaned = query
    .replace(/(怎么样|好不好|评价|攻略|是什么|简介|介绍|吗|\?|？)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const q = cleaned || query.trim();
  if (!q) return [];
  const url =
    `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}` +
    `&srlimit=${limit}&format=json&utf8=1`;
  const res = await fetchWithTimeout(
    url,
    { headers: { "User-Agent": "Stoa/0.1 (local-workbench)" } },
    6000,
  );
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: { search?: Array<{ title: string; snippet?: string }> };
  };
  const items = (data.query?.search ?? []).map((item) => ({
    title: item.title,
    url: `https://${host}/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`,
    snippet: stripTags(item.snippet ?? ""),
  }));
  return filterRelevantResults(q, items);
}

/**
 * Stable zero-key web search backed by official JSON APIs only (Wikipedia API).
 * For full general web search (Google/Baidu/Zhihu), connect Local Chrome MCP in Settings.
 */
export async function webSearch(query: string, limit = 5): Promise<WebSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  try {
    return await searchWikipediaApi(q, limit);
  } catch {
    return [];
  }
}

const MARKET_INDICES: Array<{ code: string; label: string }> = [
  { code: "s_sh000001", label: "上证指数" },
  { code: "s_sz399001", label: "深证成指" },
  { code: "s_sz399006", label: "创业板指" },
  { code: "s_hkHSI", label: "恒生指数" },
  { code: "s_usIXIC", label: "纳斯达克" },
  { code: "s_usINX", label: "标普500" },
];

/**
 * Fast-path real-time A-share, HK, and US market index quotes via Tencent Finance
 * (zero API key, pure ASCII numeric fields, sub-second response).
 */
export async function fetchLiveMarketSummary(): Promise<WebSearchResult | null> {
  try {
    const codes = MARKET_INDICES.map((m) => m.code).join(",");
    const res = await fetchWithTimeout(`https://qt.gtimg.cn/q=${codes}`, {}, 5000);
    if (!res.ok) return null;
    const raw = await res.text();
    const lines: string[] = [];
    for (const idx of MARKET_INDICES) {
      const m = raw.match(new RegExp(`v_${idx.code}="([^"]+)"`));
      if (!m) continue;
      const parts = m[1].split("~");
      const price = parts[3];
      const change = parts[4];
      const pct = parts[5];
      if (!price || price === "0.00") continue;
      const sign = Number(change) > 0 ? "+" : "";
      lines.push(`${idx.label}: ${price} (${sign}${change}, ${sign}${pct}%)`);
    }
    if (lines.length === 0) return null;
    return {
      title: `实时主要股指行情 (${new Date().toLocaleString()})`,
      url: "https://gu.qq.com",
      snippet: lines.join("；"),
    };
  } catch {
    return null;
  }
}

/**
 * Uses the active local/cloud LLM (tiny non-thinking 48-token call, ~250ms) to:
 * 1. Decide whether the latest message actually needs live web search ("NONE" for
 *    greetings, coding, or self-contained edits so web search never pollutes them).
 * 2. Rewrite contextual follow-ups like "现在再查一次" or "成都" into a clean,
 *    standalone search query using the previous turns.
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
  // Never web-search local workspace / filesystem / code inspection questions
  if (
    /(当前|这个)?(目录|项目|仓库|文件夹|工作区|代码|文件|工程)|本地文件|读一下|列出|分析.*(目录|项目|代码|文件)|\b(ls|pwd|cat|grep|git|npm|cargo)\b|@[\w.-]+/i.test(
      t,
    )
  ) {
    return null;
  }

  // Only invoke web search if the prompt plausibly asks for live/external web info
  // (or is a short follow-up after an existing web/weather/market turn)
  const needsLiveSignals =
    /(天气|气温|股市|大盘|A股|港股|美股|上证|深证|纳斯达克|标普|新闻|最新|今天|现在|今年|价格|汇率|发布|官网|搜索|搜一下|查一下|联网|怎么买|多少钱|排名|比分|怎么样|好不好|评价|攻略|地址|weather|stock|news|latest|today|price|search|http)/i;
  const recentText = opts.recentTurns.slice(-2).map((m) => m.content).join(" ");
  const isShortFollowUp = t.length <= 10 && needsLiveSignals.test(recentText);
  if (!needsLiveSignals.test(t) && !isShortFollowUp) {
    return null;
  }

  try {
    const contextLines = opts.recentTurns
      .slice(-4)
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.replace(/\s+/g, " ").slice(0, 120)}`)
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

export function isDirectStructuredQuery(query: string): boolean {
  const t = query.trim();
  const isWeather = /(天气|气温|温度|下雨|下雪|weather|forecast|temperature)/i.test(t);
  const isMarket =
    /(股市|大盘|A股|上证|深证|创业板|港股|恒生|美股|纳斯达克|标普|道琼斯|行情|stock market|s&p|nasdaq)/i.test(
      t,
    );
  return isWeather || isMarket;
}

/**
 * Industry-standard proactive Search-Then-Inject grounding for local models:
 * takes a rewritten standalone query, runs live weather / market fast-paths
 * or connected official Chrome MCP search, and formats verified facts with today's date.
 */
export async function buildWebGroundingContext(
  rewrittenQuery: string,
  chromeSearch?: (query: string) => Promise<WebSearchResult[]>,
): Promise<WebGroundingOutcome> {
  const trimmed = rewrittenQuery.trim();
  if (!trimmed) {
    return { query: "", contextBlock: "", sources: [], provider: "none" };
  }

  const isWeather = /(天气|气温|温度|下雨|下雪|weather|forecast|temperature)/i.test(trimmed);
  if (isWeather) {
    const wx = await fetchLiveWeather(trimmed);
    if (wx) {
      return {
        query: trimmed,
        sources: [wx],
        provider: "weather",
        contextBlock:
          `[Live Web Data · ${new Date().toLocaleString()}]\n` +
          `1. ${wx.title}\n   ${wx.snippet}\n   Source: ${wx.url}\n\n` +
          `Use the verified real-time data above directly in your answer. Do NOT fabricate or estimate different numbers.`,
      };
    }
  }

  const isMarket = /(股市|大盘|A股|上证|深证|创业板|港股|恒生|美股|纳斯达克|标普|道琼斯|行情|stock market|s&p|nasdaq)/i.test(trimmed);
  if (isMarket) {
    const mkt = await fetchLiveMarketSummary();
    if (mkt) {
      return {
        query: trimmed,
        sources: [mkt],
        provider: "market",
        contextBlock:
          `[Live Market Data · ${new Date().toLocaleString()}]\n` +
          `1. ${mkt.title}\n   ${mkt.snippet}\n   Source: ${mkt.url}\n\n` +
          `Present these exact verified index figures clearly (e.g. as a concise table). Do NOT fabricate additional numbers.`,
      };
    }
  }

  const effectiveQuery = trimmed;

  // Prefer live search inside the user's open Chrome via chrome-devtools-mcp when connected
  if (chromeSearch) {
    try {
      const rawChromeHits = await chromeSearch(effectiveQuery);
      const chromeHits = filterRelevantResults(effectiveQuery, rawChromeHits);
      if (chromeHits.length > 0) {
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
      }
    } catch {
      // Fall back to official Wikipedia JSON API
    }
  }

  const hits = await webSearch(effectiveQuery, 5);
  if (hits.length === 0) {
    return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
  }

  const formatted = hits
    .map((h, i) => `${i + 1}. **${h.title}**\n   ${h.snippet}\n   URL: ${h.url}`)
    .join("\n\n");

  return {
    query: effectiveQuery,
    sources: hits,
    provider: "wiki",
    contextBlock:
      `[Verified Reference Data · ${new Date().toLocaleString()} · Query: "${effectiveQuery}"]\n\n` +
      `${formatted}\n\n` +
      `Answer grounded in these verified references and cite relevant links. If the references do not cover a specific aspect (e.g. recent reviews), state that clearly rather than speculating.`,
  };
}

/**
 * Fetches a web page and extracts readable plain text/Markdown.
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
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/json,text/plain,*/*",
      },
    },
    8000,
  );
  if (!res.ok) {
    throw new Error(`Fetch HTTP ${res.status}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  if (contentType.includes("application/json") || contentType.includes("text/plain")) {
    return raw.slice(0, maxChars);
  }
  const cleaned = raw
    .replace(/<(script|style|noscript|svg|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const lines = decodeHtmlEntities(cleaned)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0);
  return lines.join("\n").slice(0, maxChars);
}
