import {
  getLastChromeSearchDiagnostic,
  isChromeMcpConnected,
  searchInConnectedChrome,
} from "./mcp-stdio";
import {
  filterRelevantResults,
  searchViaCloudApi,
  type CloudSearchConfig,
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
  const limit = opts?.limit ?? 5;
  const ready = listReadySearchProviders(opts?.cloudSearch);
  let lastDiagnostic: string | undefined;

  for (const prov of ready) {
    try {
      const raw = await prov.search(query, limit, opts?.cloudSearch, opts?.signal);
      const results =
        opts?.filterRelevance !== false ? filterRelevantResults(query, raw) : raw;
      if (results.length > 0) {
        return { provider: prov.id, label: prov.label, results };
      }
      if (prov.id === "chrome") {
        lastDiagnostic = getLastChromeSearchDiagnostic() || lastDiagnostic;
      }
    } catch (err) {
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
