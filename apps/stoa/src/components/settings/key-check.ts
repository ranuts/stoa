import { signal } from "nsh";
import { CLOUD_PROVIDERS, fetchProviderModels } from "../../inference/cloud-presets";

export type KeyCheckState = "checking" | "accepted" | "refused" | "unknown";

export interface ProviderKey {
  providerId: string;
  url: string;
  key: string;
}

/** The last check of each provider, which says nothing about another key or address. */
const checks = signal<Record<string, ProviderKey & { state: KeyCheckState }>>({});

const trimmed = ({ providerId, url, key }: ProviderKey): ProviderKey => ({
  providerId,
  url: url.trim(),
  key: key.trim(),
});

function setCheck(target: ProviderKey, state: KeyCheckState): void {
  checks.update((prev) => ({ ...prev, [target.providerId]: { ...trimmed(target), state } }));
}

export function keyCheckState(target: ProviderKey): KeyCheckState | null {
  const { providerId, url, key } = trimmed(target);
  const last = checks()[providerId];
  return last?.key === key && last.url === url ? last.state : null;
}

/** These give their list to anyone, or are a server of the user's own. */
const OPEN_LISTS = new Set(["openrouter", "local-gateway"]);

/** Whether this address is known to give its model list only for a valid key. */
function checksKeys({ providerId, url }: ProviderKey): boolean {
  const preset = CLOUD_PROVIDERS.find((p) => p.id === providerId);
  if (!preset || OPEN_LISTS.has(providerId)) return false;
  try {
    return new URL(url.trim()).host === new URL(preset.baseUrl).host;
  } catch {
    return false;
  }
}

/** Reads what the answer to a request for the model list says about the key it was sent with. */
export function recordKeyCheck(target: ProviderKey, answer: { ok: boolean; error?: string }): void {
  const status = answer.error?.match(/^HTTP (\d+)$/)?.[1];
  // Gemini and Grok answer a wrong key with 400. A 403 can also mean the region or a limited key
  const isRefusal =
    status === "401" || (status === "400" && (target.providerId === "gemini" || target.providerId === "grok"));
  const isProof = answer.ok && checksKeys(target);
  setCheck(target, isRefusal ? "refused" : isProof ? "accepted" : "unknown");
}

/** Asks the provider once for each key and address. */
export async function checkProviderKey(target: ProviderKey): Promise<void> {
  if (!target.key.trim() || keyCheckState(target)) return;
  setCheck(target, "checking");
  const { url, key } = trimmed(target);
  const answer = await fetchProviderModels(url, key);
  // The key or the address may have changed meanwhile
  if (keyCheckState(target) === "checking") recordKeyCheck(target, answer);
}
