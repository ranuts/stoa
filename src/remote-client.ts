import type { RemoteDesktopSnapshot } from "./gateway";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";

const REMOTE_KEYCHAIN_ACCOUNT = "remote-desktop-pair";

export interface RemoteDesktopConfig {
  url: string;
  token: string;
}

export async function loadSavedRemoteDesktop(): Promise<RemoteDesktopConfig | null> {
  try {
    const raw = await loadCloudApiKeySecure(REMOTE_KEYCHAIN_ACCOUNT);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RemoteDesktopConfig>;
    if (parsed.url && parsed.token) {
      return { url: parsed.url, token: parsed.token };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveRemoteDesktopConfig(cfg: RemoteDesktopConfig | null): Promise<void> {
  await saveCloudApiKeySecure(cfg ? JSON.stringify(cfg) : "", REMOTE_KEYCHAIN_ACCOUNT);
}

/**
 * Parses a desktop pairing link (`stoa://pair?url=http%3A%2F%2F192.168.1.42%3A11435&token=...`)
 * or raw `http(s)://...` URL + token pair with zero regex.
 */
export function parsePairingLink(raw: string): RemoteDesktopConfig | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol === "stoa:" && (u.hostname === "pair" || u.pathname === "/pair")) {
      const targetUrl = (u.searchParams.get("url") ?? "").trim();
      const token = (u.searchParams.get("token") ?? "").trim();
      if (!targetUrl || !token) return null;
      let cleanUrl = targetUrl;
      while (cleanUrl.endsWith("/")) cleanUrl = cleanUrl.slice(0, -1);
      return { url: cleanUrl, token };
    }
  } catch {
    // not a valid URL
  }
  return null;
}

function normalizeRemoteUrl(url: string): string {
  let clean = url.trim();
  while (clean.endsWith("/")) clean = clean.slice(0, -1);
  return clean;
}

async function fetchRemoteJson<T>(
  cfg: RemoteDesktopConfig,
  path: string,
  init?: RequestInit,
  timeoutMs = 5000,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${normalizeRemoteUrl(cfg.url)}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new Error(`Desktop bridge HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRemoteDesktopStatus(
  cfg: RemoteDesktopConfig,
): Promise<{ ok: boolean; lanIp: string | null; state: RemoteDesktopSnapshot | null }> {
  return fetchRemoteJson(cfg, "/stoa/v1/status", { method: "GET" }, 4000);
}

export async function sendRemotePrompt(
  cfg: RemoteDesktopConfig,
  text: string,
  sessionId?: string,
): Promise<void> {
  await fetchRemoteJson(
    cfg,
    "/stoa/v1/prompt",
    {
      method: "POST",
      body: JSON.stringify({ text, sessionId }),
    },
    6000,
  );
}

export async function sendRemoteApproval(
  cfg: RemoteDesktopConfig,
  decision: "allow-once" | "allow-session" | "deny",
  feedback?: string,
): Promise<void> {
  await fetchRemoteJson(
    cfg,
    "/stoa/v1/approval",
    {
      method: "POST",
      body: JSON.stringify({ decision, feedback }),
    },
    6000,
  );
}

export async function sendRemoteAbort(cfg: RemoteDesktopConfig): Promise<void> {
  await fetchRemoteJson(cfg, "/stoa/v1/abort", { method: "POST" }, 4000);
}
