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

const healthMap = new Map<string, ProviderHealthStats>();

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
  return { ...getOrCreateStats(providerId, now) };
}

export function getAllProviderHealth(now = Date.now()): Record<string, ProviderHealthStats> {
  const out: Record<string, ProviderHealthStats> = {};
  for (const [id] of healthMap) {
    out[id] = getProviderHealth(id, now);
  }
  return out;
}

export function isProviderCoolingDown(providerId: string, now = Date.now()): boolean {
  const st = healthMap.get(providerId);
  return Boolean(st && st.cooldownUntil > now);
}

export function recordProviderSuccess(
  providerId: string,
  metrics?: { wallMs?: number; predictedN?: number },
  now = Date.now(),
): void {
  const st = getOrCreateStats(providerId, now);
  st.requestsToday += 1;
  st.outputTokensToday += metrics?.predictedN ?? 0;
  if (typeof metrics?.wallMs === "number" && metrics.wallMs > 0) {
    st.lastLatencyMs = metrics.wallMs;
  }
  st.cooldownUntil = 0;
  st.consecutiveFailures = 0;
  st.lastError = undefined;
}

export function isFailoverEligibleError(errMsg: string): boolean {
  return /\b(429|500|502|503|504|529)\b|rate[\s_-]?limit|quota|insufficient_quota|overloaded|temporarily unavailable|fetch failed|econnrefused|network|timed out/i.test(
    errMsg,
  );
}

export function recordProviderFailure(
  providerId: string,
  errMsg: string,
  now = Date.now(),
): number {
  const st = getOrCreateStats(providerId, now);
  st.consecutiveFailures += 1;
  st.lastError = errMsg.slice(0, 140);
  const isQuota = /quota|insufficient_quota|billing|credit/i.test(errMsg);
  const isRateLimit = /\b429\b|rate[\s_-]?limit|overloaded/i.test(errMsg);
  const cooldownMs = isQuota ? 5 * 60_000 : isRateLimit ? 60_000 : 30_000;
  st.cooldownUntil = now + cooldownMs;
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
  now?: number;
}): FailoverCandidate[] {
  const now = opts.now ?? Date.now();
  const primary = detectCloudProvider(opts.primaryBaseUrl, opts.providerUrls);
  const excluded = new Set(opts.excludeProviderIds ?? []);
  if (primary) excluded.add(primary.id);

  const candidates: FailoverCandidate[] = [];
  for (const preset of CLOUD_PROVIDERS) {
    if (excluded.has(preset.id)) continue;
    if (isProviderCoolingDown(preset.id, now)) continue;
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

export function resetProviderPoolForTests(): void {
  healthMap.clear();
}
