import {
  getLastChromeSearchDiagnostic,
  isChromeMcpConnected,
  searchInConnectedChrome,
} from "./mcp-stdio";
import { maskSecretsForCloud } from "./secret-mask";
import {
  filterRelevantResults,
  searchViaCloudApi,
  type CloudSearchConfig,
  type WebGroundingOutcome,
  type WebSearchResult,
} from "./web";

export type SearchProviderId = "chrome" | "tavily" | "brave" | (string & {});

export interface SearchProvider {
  id: SearchProviderId;
  label: string;
  isAvailable: (cloudSearch?: CloudSearchConfig) => boolean;
  search: (
    query: string,
    limit: number,
    cloudSearch?: CloudSearchConfig,
    signal?: AbortSignal,
  ) => Promise<WebSearchResult[]>;
}

const chromeSearchProvider: SearchProvider = {
  id: "chrome",
  label: "Live Chrome Browser Search",
  isAvailable: () => isChromeMcpConnected(),
  search: (query, limit) => searchInConnectedChrome(query, limit),
};

const tavilySearchProvider: SearchProvider = {
  id: "tavily",
  label: "Live Tavily Search",
  isAvailable: (cfg) => Boolean(cfg && cfg.provider === "tavily" && cfg.apiKey.trim()),
  search: (query, limit, cfg, signal) =>
    cfg ? searchViaCloudApi(cfg, query, limit, signal) : Promise.resolve([]),
};

const braveSearchProvider: SearchProvider = {
  id: "brave",
  label: "Live Brave Search",
  isAvailable: (cfg) => Boolean(cfg && cfg.provider === "brave" && cfg.apiKey.trim()),
  search: (query, limit, cfg, signal) =>
    cfg ? searchViaCloudApi(cfg, query, limit, signal) : Promise.resolve([]),
};

const providers: SearchProvider[] = [
  chromeSearchProvider,
  tavilySearchProvider,
  braveSearchProvider,
];

export function registerSearchProvider(provider: SearchProvider): void {
  const idx = providers.findIndex((p) => p.id === provider.id);
  if (idx >= 0) providers[idx] = provider;
  else providers.push(provider);
}

export function listReadySearchProviders(cloudSearch?: CloudSearchConfig): SearchProvider[] {
  return providers.filter((p) => p.isAvailable(cloudSearch));
}

export function hasAnySearchProvider(cloudSearch?: CloudSearchConfig): boolean {
  return listReadySearchProviders(cloudSearch).length > 0;
}

/**
 * Runs a live web search across all ready registered providers in priority order
 * (Chrome MCP first, then configured Tavily / Brave / custom providers) with
 * relevance filtering. Shared by both proactive grounding and the `web_search` tool.
 */
export async function executeUnifiedWebSearch(
  query: string,
  opts?: {
    limit?: number;
    cloudSearch?: CloudSearchConfig;
    signal?: AbortSignal;
    filterRelevance?: boolean;
  },
): Promise<{
  provider: SearchProviderId | "none";
  label: string;
  results: WebSearchResult[];
  diagnostic?: string;
}> {
  const safeQuery = maskSecretsForCloud(query.trim()).text.trim();
  if (!safeQuery) {
    return { provider: "none", label: "", results: [] };
  }
  const limit = opts?.limit ?? 5;
  const ready = listReadySearchProviders(opts?.cloudSearch);
  let lastDiagnostic: string | undefined;

  for (const prov of ready) {
    try {
      const raw = await prov.search(safeQuery, limit, opts?.cloudSearch, opts?.signal);
      const results =
        opts?.filterRelevance !== false ? filterRelevantResults(safeQuery, raw) : raw;
      if (results.length > 0) {
        return { provider: prov.id, label: prov.label, results };
      }
      if (prov.id === "chrome") {
        lastDiagnostic = getLastChromeSearchDiagnostic() || lastDiagnostic;
      }
    } catch (err) {
      if (opts?.signal?.aborted) throw err;
      lastDiagnostic = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    provider: "none",
    label: "",
    results: [],
    diagnostic: lastDiagnostic,
  };
}

/**
 * Proactive web-grounding helper backed by the shared `executeUnifiedWebSearch`
 * registry (Chrome MCP, Tavily, Brave, and any custom registered search provider).
 */
export async function buildUnifiedWebGroundingContext(
  rewrittenQuery: string,
  cloudSearch?: CloudSearchConfig,
  signal?: AbortSignal,
): Promise<WebGroundingOutcome> {
  const effectiveQuery = rewrittenQuery.trim();
  if (!effectiveQuery) {
    return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
  }
  const res = await executeUnifiedWebSearch(effectiveQuery, {
    limit: 5,
    cloudSearch,
    signal,
    filterRelevance: true,
  });
  if (res.results.length === 0 || res.provider === "none") {
    return { query: effectiveQuery, contextBlock: "", sources: [], provider: "none" };
  }
  const formatted = res.results
    .map((h, i) => `${i + 1}. **${h.title}**\n   ${h.snippet}\n   URL: ${h.url}`)
    .join("\n\n");
  const provider: WebGroundingOutcome["provider"] =
    res.provider === "chrome"
      ? "chrome"
      : res.provider === "brave"
        ? "brave"
        : "tavily";
  return {
    query: effectiveQuery,
    sources: res.results,
    provider,
    contextBlock:
      `[${res.label} · ${new Date().toLocaleString()} · Query: "${effectiveQuery}"]\n\n` +
      `${formatted}\n\n` +
      `Answer strictly grounded in these live search results and cite relevant source links.`,
  };
}
