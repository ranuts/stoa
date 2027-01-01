import { WEB_PROVIDERS, defaultWebSettings, type WebProviderId, type WebSettings } from "./web-providers";

export const STORAGE_SETTINGS_KEY = "stoa.web.settings.v1";
export const SESSION_KEYS_KEY = "stoa.web.sessionKeys.v1";

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type ProviderKeys = WebSettings["keys"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRecord(store: KeyValueStore, key: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(store.getItem(key) ?? "{}");
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseKeys(value: unknown): ProviderKeys {
  const keys: ProviderKeys = {};
  if (!isRecord(value)) return keys;
  for (const { id } of WEB_PROVIDERS) {
    const key = value[id];
    if (typeof key === "string") keys[id] = key;
  }
  return keys;
}

function isProviderId(value: unknown): value is WebProviderId {
  return WEB_PROVIDERS.some((p) => p.id === value);
}

export function loadWebSettings(local: KeyValueStore, session: KeyValueStore): WebSettings {
  const saved = readRecord(local, STORAGE_SETTINGS_KEY);
  const base = defaultWebSettings();
  const str = (key: "model" | "customBaseUrl" | "customModel" | "systemPrompt"): string => {
    const value = saved[key];
    return typeof value === "string" ? value : base[key];
  };
  const keyStorage = saved.keyStorage === "session" ? "session" : "local";
  const providerModels = parseKeys(saved.providerModels);
  return {
    providerId: isProviderId(saved.providerId) ? saved.providerId : base.providerId,
    model: str("model"),
    ...(Object.keys(providerModels).length > 0 ? { providerModels } : {}),
    keys: parseKeys(keyStorage === "session" ? readRecord(session, SESSION_KEYS_KEY) : saved.keys),
    keyStorage,
    customBaseUrl: str("customBaseUrl"),
    customModel: str("customModel"),
    systemPrompt: str("systemPrompt"),
    temperature: typeof saved.temperature === "number" ? saved.temperature : base.temperature,
    ...(typeof saved.enableThinking === "boolean" ? { enableThinking: saved.enableThinking } : {}),
  };
}

/** Persists settings; API keys live in exactly one of localStorage or sessionStorage. */
export function saveWebSettings(
  settings: WebSettings,
  local: KeyValueStore,
  session: KeyValueStore,
): void {
  if (settings.keyStorage === "session") {
    session.setItem(SESSION_KEYS_KEY, JSON.stringify(settings.keys));
    local.setItem(STORAGE_SETTINGS_KEY, JSON.stringify({ ...settings, keys: {} }));
  } else {
    local.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    session.removeItem(SESSION_KEYS_KEY);
  }
}

/**
 * This tab's settings after another tab saved its own. Keys kept for the session never reach
 * other tabs, so this tab keeps those it has.
 */
export function followWebSettings(current: WebSettings, local: KeyValueStore, session: KeyValueStore): WebSettings {
  const saved = loadWebSettings(local, session);
  return saved.keyStorage === "session" ? { ...saved, keys: current.keys } : saved;
}
