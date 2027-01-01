import type { ShowNotice } from "../notice-duration";
import { batch, untracked } from "nsh";
import { tr } from "../i18n";
import {
  CLOUD_PROVIDERS,
  type CloudProviderId,
  type CloudProviderPreset,
  detectCloudProvider,
} from "../inference/cloud-presets";
import { readSecret, readSecrets, saveCloudApiKeySecure, type SecretRead } from "../keychain";
import type { AppStore } from "./useAppStore";

/** Older versions kept the key of the model in use only here, without saying whose it is. */
const SHARED_ENTRY = "";
const RETRY_DELAY_MS = 5000;
// Asking a locked keychain may show the system's unlock dialog, so not each time the app comes forward
const RETRY_INTERVAL_MS = 60_000;

type SavedKeys = Record<string, SecretRead>;

type RestoredKey =
  /** `adoptFor`: the key came from the shared entry and belongs to this provider. */
  | { status: "found"; key: string; adoptFor?: CloudProviderId }
  | { status: "missing" }
  /** Something that decides this could not be read. */
  | { status: "failed" };

/** An address the user entered may work without a key; the preset ones do not. */
function requiresKey(prov: CloudProviderPreset, baseUrl: string): boolean {
  if (prov.allowEmptyKey) return false;
  return !prov.isCustom || baseUrl.trim().replace(/\/+$/, "") === prov.baseUrl;
}

/**
 * The key for the saved endpoint. The shared entry may hold the key of a provider used earlier, so
 * it counts only for a known service that needs a key, has none of its own, and when no other
 * provider has that same key.
 */
export function restoreCloudKey(
  baseUrl: string,
  providerUrls: Record<string, string>,
  saved: SavedKeys,
): RestoredKey {
  const prov = detectCloudProvider(baseUrl, providerUrls);
  if (!prov) return { status: "missing" };
  const own = saved[prov.id];
  if (own?.status === "found") return { status: "found", key: own.value };
  if (own?.status === "failed") return { status: "failed" };
  if (prov.isCustom || prov.allowEmptyKey) return { status: "missing" };
  const shared = saved[SHARED_ENTRY];
  if (shared?.status === "failed") return { status: "failed" };
  if (shared?.status !== "found") return { status: "missing" };
  const others = CLOUD_PROVIDERS.map((p) => saved[p.id]);
  if (others.some((o) => o?.status === "found" && o.value === shared.value)) return { status: "missing" };
  if (others.some((o) => o?.status === "failed")) return { status: "failed" };
  return { status: "found", key: shared.value, adoptFor: prov.id };
}

/** Makes a cloud model the one in use, with only the key of its own provider. */
export function switchCloudModel(
  store: AppStore,
  target: { baseUrl: string; apiKey: string; model: string },
  save = saveCloudApiKeySecure,
): void {
  batch(() => {
    store.cloudConfig.set(target);
    store.routeTarget.set("cloud");
  });
  // An empty key removes the previous provider's
  void save(target.apiKey);
}

/** Gives the cloud model last chosen its provider's new key; false if it is another provider's. */
export function replaceKeyInUse(store: AppStore, providerId: string, key: string): boolean {
  const config = store.cloudConfig();
  if (detectCloudProvider(config.baseUrl, store.cloudProviderUrls())?.id !== providerId) return false;
  store.cloudConfig.set({ ...config, apiKey: key });
  return true;
}

/** Reads the saved API keys at launch, and again later those the keychain did not give. */
export function createCloudKeys(
  store: AppStore,
  showNotice: ShowNotice,
  keychain = { read: readSecret, save: saveCloudApiKeySecure },
) {
  let saved: SavedKeys = {};
  let lastReadAt = 0;
  let isReading = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const unread = () => Object.keys(saved).filter((id) => saved[id].status === "failed");

  async function read(): Promise<void> {
    const keyedProviderIds = CLOUD_PROVIDERS.filter((p) => requiresKey(p, p.baseUrl)).map((p) => p.id);
    saved = await readSecrets([SHARED_ENTRY, ...keyedProviderIds], keychain.read);
    lastReadAt = Date.now();
  }

  /** Gives the store the keys just read. What the user entered meanwhile stays. */
  function apply(justRead: SavedKeys): RestoredKey["status"] {
    const config = store.cloudConfig();
    const prov = detectCloudProvider(config.baseUrl, store.cloudProviderUrls());
    const restored = restoreCloudKey(config.baseUrl, store.cloudProviderUrls(), saved);
    const keys: Record<string, string> = {};
    for (const { id } of CLOUD_PROVIDERS) {
      const entry = justRead[id];
      if (entry?.status === "found") keys[id] = entry.value;
    }
    if (restored.status === "found" && restored.adoptFor && !store.cloudProviderKeys()[restored.adoptFor]) {
      keys[restored.adoptFor] = restored.key;
      // The shared entry is replaced as soon as another model is used
      void keychain.save(restored.key, restored.adoptFor);
    }
    batch(() => {
      store.cloudProviderKeys.update((now) => ({ ...keys, ...now }));
      if (config.apiKey.trim()) return;
      const key = prov ? store.cloudProviderKeys()[prov.id]?.trim() : "";
      if (key) {
        store.cloudConfig.set({ ...config, apiKey: key });
      } else if (
        restored.status === "missing" &&
        store.routeTarget() === "cloud" &&
        (!prov || requiresKey(prov, config.baseUrl))
      ) {
        store.routeTarget.set("local");
      }
    });
    return restored.status;
  }

  async function readAgain(): Promise<void> {
    if (isReading) return;
    const ids = unread();
    if (ids.length === 0) return;
    isReading = true;
    try {
      // The shared entry too: it may have been replaced or cleared since
      const justRead = await readSecrets(Array.from(new Set([SHARED_ENTRY, ...ids])), keychain.read);
      saved = { ...saved, ...justRead };
      lastReadAt = Date.now();
      untracked(() => apply(justRead));
    } finally {
      isReading = false;
    }
  }

  return {
    read,
    /** To be called once the saved settings are in the store. */
    applyAtLaunch(): void {
      const status = apply(saved);
      if (status === "failed" && store.routeTarget() === "cloud") {
        showNotice(tr(store.locale(), "notices.cloudKeyUnreadable"), true);
      }
      if (unread().length > 0) retryTimer = setTimeout(() => void readAgain(), RETRY_DELAY_MS);
    },
    /** For when the user comes back to the app: the keychain may be unlocked by now. */
    retryIfDue(): void {
      if (Date.now() - lastReadAt >= RETRY_INTERVAL_MS) void readAgain();
    },
    readAgain,
    dispose(): void {
      if (retryTimer) clearTimeout(retryTimer);
    },
  };
}
