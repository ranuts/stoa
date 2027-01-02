import { signal, Storage } from "nsh";
import { isContextOverflowError, OUT_OF_CREDIT } from "../secret-mask";
import { CLOUD_PROVIDERS, detectCloudProvider, type CloudProviderId } from "./cloud-presets";

export interface ProviderHealthStats {
  providerId: string;
  requestsToday: number;
  outputTokensToday: number;
  lastLatencyMs?: number;
  cooldownUntil: number;
  lastError?: string;
  consecutiveFailures: number;
  dayKey: string;
}

export interface FailoverCandidate {
  providerId: CloudProviderId;
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface DetectedLocalGateway {
  name: string;
  baseUrl: string;
  port: number;
  models: string[];
}

const PROVIDER_HEALTH_STORAGE_KEY = "stoa.provider-health.v1";
const healthMap = new Map<string, ProviderHealthStats>();
let healthHydrated = false;
let customFailoverOrder: string[] = [];

export const providerHealthVersion = signal(0);

function ensureHealthHydrated(): void {
  if (healthHydrated) return;
  healthHydrated = true;
  try {
    void Storage.getItem(PROVIDER_HEALTH_STORAGE_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw) as Record<string, ProviderHealthStats>;
        if (!parsed || typeof parsed !== "object") return;
        let changed = false;
        for (const [id, st] of Object.entries(parsed)) {
          if (!st || typeof st.providerId !== "string" || typeof st.dayKey !== "string") continue;
          const cur = healthMap.get(id);
          if (!cur) {
            healthMap.set(id, st);
            changed = true;
          } else if (cur.dayKey === st.dayKey) {
            cur.requestsToday += st.requestsToday;
            cur.outputTokensToday += st.outputTokensToday;
            if (!cur.lastLatencyMs && st.lastLatencyMs) cur.lastLatencyMs = st.lastLatencyMs;
            changed = true;
          }
        }
        if (changed) providerHealthVersion.update((v) => v + 1);
      })
      .catch(() => undefined);
  } catch {
    // ignore storage errors in test/headless environments
  }
}

function persistHealthMap(): void {
  try {
    const obj: Record<string, ProviderHealthStats> = {};
    for (const [id, st] of healthMap) obj[id] = st;
    void Storage.setItem(PROVIDER_HEALTH_STORAGE_KEY, JSON.stringify(obj)).catch(() => undefined);
  } catch {
    // ignore
  }
}

export function getProviderFailoverOrder(): string[] {
  return [...customFailoverOrder];
}

export function setProviderFailoverOrder(order: string[]): void {
  customFailoverOrder = Array.from(new Set(order.filter(Boolean)));
}

const KNOWN_LOCAL_GATEWAY_PROBES: Array<{ port: number; name: string; baseUrl: string }> = [
  { port: 11434, name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  { port: 1234, name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
  { port: 4000, name: "LiteLLM / Magpie", baseUrl: "http://127.0.0.1:4000/v1" },
  { port: 8317, name: "Magpie / CLIProxy", baseUrl: "http://127.0.0.1:8317/v1" },
  { port: 8787, name: "Local Gateway :8787", baseUrl: "http://127.0.0.1:8787/v1" },
  { port: 3000, name: "Local Gateway :3000", baseUrl: "http://127.0.0.1:3000/v1" },
];

/**
 * Probes well-known localhost ports in parallel with a short timeout to auto-discover
 * running Ollama, LM Studio, LiteLLM, or Magpie gateways without manual port guessing.
 */
export async function detectLocalGateways(timeoutMs = 900): Promise<DetectedLocalGateway[]> {
  const results = await Promise.all(
    KNOWN_LOCAL_GATEWAY_PROBES.map(async (probe): Promise<DetectedLocalGateway | null> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${probe.baseUrl}/models`, {
          headers: { Accept: "application/json" },
          signal: ctrl.signal,
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { data?: Array<{ id?: string }> };
        const models = Array.isArray(data?.data)
          ? data.data.map((m) => String(m?.id ?? "")).filter(Boolean)
          : [];
        return {
          name: probe.name,
          baseUrl: probe.baseUrl,
          port: probe.port,
          models,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return results.filter((r): r is DetectedLocalGateway => r !== null);
}

function currentDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function getOrCreateStats(providerId: string, now = Date.now()): ProviderHealthStats {
  const day = currentDayKey(now);
  const existing = healthMap.get(providerId);
  if (existing) {
    if (existing.dayKey !== day) {
      existing.requestsToday = 0;
      existing.outputTokensToday = 0;
      existing.dayKey = day;
    }
    return existing;
  }
  const fresh: ProviderHealthStats = {
    providerId,
    requestsToday: 0,
    outputTokensToday: 0,
    cooldownUntil: 0,
    consecutiveFailures: 0,
    dayKey: day,
  };
  healthMap.set(providerId, fresh);
  return fresh;
}

export function getProviderHealth(providerId: string, now = Date.now()): ProviderHealthStats {
  ensureHealthHydrated();
  return { ...getOrCreateStats(providerId, now) };
}

export function isProviderCoolingDown(providerId: string, now = Date.now()): boolean {
  ensureHealthHydrated();
  const st = healthMap.get(providerId);
  return Boolean(st && st.cooldownUntil > now);
}

export function resetProviderCooldown(providerId: string): void {
  ensureHealthHydrated();
  const st = healthMap.get(providerId);
  if (st) {
    st.cooldownUntil = 0;
    st.consecutiveFailures = 0;
    st.lastError = undefined;
    persistHealthMap();
    providerHealthVersion.update((v) => v + 1);
  }
}

export function recordProviderSuccess(
  providerId: string,
  metrics?: { wallMs?: number; predictedN?: number },
  now = Date.now(),
): void {
  ensureHealthHydrated();
  const st = getOrCreateStats(providerId, now);
  st.requestsToday += 1;
  st.outputTokensToday += metrics?.predictedN ?? 0;
  if (typeof metrics?.wallMs === "number" && metrics.wallMs > 0) {
    st.lastLatencyMs = metrics.wallMs;
  }
  st.cooldownUntil = 0;
  st.consecutiveFailures = 0;
  st.lastError = undefined;
  persistHealthMap();
  providerHealthVersion.update((v) => v + 1);
}

/** Nothing answered at the address, as opposed to an answer that reports a problem. */
export function isUnreachableError(message: string): boolean {
  return /network request failed|failed to fetch|failed to lookup|network is unreachable|fetch failed|econnrefused|econnreset|enotfound|ehostunreach|connection refused|error sending request|dns error/i.test(
    message,
  );
}

const LIMIT_RE =
  /rate[\s_-]?limit|usage[\s_-]?limit|limit reached|hit your limit|quota|credit balance|overloaded|temporarily unavailable/i;

/** Whether another provider may take over. A wrong key or a bad request is for the user to see. */
export function isFailoverEligibleError(errMsg: string): boolean {
  // The provider is fine, whatever status or numbers this comes with: the conversation has to become shorter
  if (isContextOverflowError(errMsg)) return false;
  const status = errMsg.match(/\bHTTP (\d{3})\b/)?.[1];
  // The rest of the message quotes the provider and may hold any number or word
  // Some answer an account that has run out as a bad or forbidden request
  if (status === "400" || status === "403") return OUT_OF_CREDIT.test(errMsg) || /usage[\s_-]?limit/i.test(errMsg);
  if (status) return /^(402|429|500|502|503|504|529)$/.test(status);
  if (LIMIT_RE.test(errMsg) || OUT_OF_CREDIT.test(errMsg)) return true;
  return /\b(402|429|500|502|503|504|529)\b|fetch failed|econnrefused|network|timed out|stream stalled/i.test(errMsg);
}

let cooldownExpiryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleNextCooldownExpiry(now = Date.now()): void {
  if (cooldownExpiryTimer) {
    clearTimeout(cooldownExpiryTimer);
    cooldownExpiryTimer = null;
  }
  let earliest = Number.POSITIVE_INFINITY;
  for (const st of healthMap.values()) {
    if (st.cooldownUntil > now && st.cooldownUntil < earliest) {
      earliest = st.cooldownUntil;
    }
  }
  if (!Number.isFinite(earliest)) return;
  const delay = Math.max(50, Math.min(earliest - now + 50, 10 * 60_000));
  cooldownExpiryTimer = setTimeout(() => {
    cooldownExpiryTimer = null;
    providerHealthVersion.update((v) => v + 1);
    scheduleNextCooldownExpiry();
  }, delay);
}

export function recordProviderFailure(
  providerId: string,
  errMsg: string,
  now = Date.now(),
): number {
  ensureHealthHydrated();
  const st = getOrCreateStats(providerId, now);
  st.consecutiveFailures += 1;
  st.lastError = errMsg.slice(0, 140);
  const isQuota =
    OUT_OF_CREDIT.test(errMsg) ||
    /quota|billing|credit|usage[\s_-]?limit|limit reached|hit your limit/i.test(errMsg);
  const isRateLimit = /\b429\b|rate[\s_-]?limit|overloaded/i.test(errMsg);
  const cooldownMs = isQuota ? 5 * 60_000 : isRateLimit ? 60_000 : 30_000;
  st.cooldownUntil = now + cooldownMs;
  persistHealthMap();
  providerHealthVersion.update((v) => v + 1);
  scheduleNextCooldownExpiry(now);
  return cooldownMs;
}

/**
 * Builds an ordered list of compliant backup Cloud providers from keys & URLs
 * the user explicitly configured (Official APIs, Coding Plans, OpenRouter, or
 * user-hosted Local Gateway). Never touches consumer-subscription OAuth scraping.
 */
export function buildCompliantFailoverCandidates(opts: {
  primaryBaseUrl: string;
  primaryModel: string;
  providerKeys: Record<string, string>;
  providerUrls?: Record<string, string>;
  providerModels?: Record<string, string[]>;
  excludeProviderIds?: Set<string>;
  includeCoolingDown?: boolean;
  now?: number;
}): FailoverCandidate[] {
  const now = opts.now ?? Date.now();
  const primary = detectCloudProvider(opts.primaryBaseUrl, opts.providerUrls);
  const excluded = new Set(opts.excludeProviderIds ?? []);
  if (primary) excluded.add(primary.id);

  const orderRank = (id: string): number => {
    const idx = customFailoverOrder.indexOf(id);
    return idx >= 0 ? idx : 999;
  };
  const orderedPresets = [...CLOUD_PROVIDERS].sort((a, b) => orderRank(a.id) - orderRank(b.id));

  const candidates: FailoverCandidate[] = [];
  for (const preset of orderedPresets) {
    if (excluded.has(preset.id)) continue;
    if (!opts.includeCoolingDown && isProviderCoolingDown(preset.id, now)) continue;
    const key = (opts.providerKeys[preset.id] ?? "").trim();
    const customUrl = (opts.providerUrls?.[preset.id] ?? "").trim();
    const baseUrl = customUrl || preset.baseUrl;
    const models = opts.providerModels?.[preset.id]?.length
      ? opts.providerModels[preset.id]
      : preset.models;
    const model = models[0] || preset.defaultModel;

    if (!model) continue;
    // Standard providers require an explicit API key; local-gateway requires explicit custom URL or key
    if (!preset.allowEmptyKey && !key) continue;
    if (preset.allowEmptyKey && !customUrl && !key) continue;

    candidates.push({
      providerId: preset.id,
      label: preset.label,
      baseUrl,
      apiKey: key,
      model,
    });
  }
  return candidates;
}

export interface DailyUsageSummary {
  localRequests: number;
  localOutputTokens: number;
  cloudRequests: number;
  cloudOutputTokens: number;
  estimatedLocalSavedUsd: number;
}

// Blended flagship cloud output rate ($15 / 1M output tokens) for what local replies would have cost
const BLENDED_CLOUD_USD_PER_1K_OUT = 0.015;

export function isNonPerTokenProvider(providerId: string): boolean {
  if (providerId === "local") return true;
  const preset = CLOUD_PROVIDERS.find((p) => p.id === providerId);
  return preset ? preset.capabilities.billingModel !== "per-token" : false;
}

export function getDailyUsageSummary(now = Date.now()): DailyUsageSummary {
  ensureHealthHydrated();
  const day = currentDayKey(now);
  let localRequests = 0;
  let localOutputTokens = 0;
  let cloudRequests = 0;
  let cloudOutputTokens = 0;
  for (const st of healthMap.values()) {
    if (st.dayKey !== day) continue;
    if (isNonPerTokenProvider(st.providerId)) {
      localRequests += st.requestsToday;
      localOutputTokens += st.outputTokensToday;
    } else {
      cloudRequests += st.requestsToday;
      cloudOutputTokens += st.outputTokensToday;
    }
  }
  return {
    localRequests,
    localOutputTokens,
    cloudRequests,
    cloudOutputTokens,
    estimatedLocalSavedUsd: (localOutputTokens / 1000) * BLENDED_CLOUD_USD_PER_1K_OUT,
  };
}

export function resetProviderPoolForTests(): void {
  healthMap.clear();
  healthHydrated = true;
  customFailoverOrder = [];
  try {
    void Storage.removeItem(PROVIDER_HEALTH_STORAGE_KEY).catch(() => undefined);
  } catch {
    // ignore
  }
  providerHealthVersion.update((v) => v + 1);
}
