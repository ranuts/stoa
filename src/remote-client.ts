import { Storage } from "nsh";
import { decryptE2eeJson, encryptE2eeJson } from "./e2ee";
import { DEFAULT_RELAY_ORIGIN, type RemoteDesktopSnapshot } from "./gateway";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";
import { detectPlatform } from "./platform";

const MOBILE_CLIENT_ID_STORAGE_KEY = "stoa_mobile_client_id_v1";
let cachedMobileClientId: string | null = null;
let mobileClientIdPromise: Promise<string> | null = null;

function makeFreshMobileClientId(): string {
  return `mob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function ensureMobileClientId(): Promise<string> {
  if (cachedMobileClientId) return cachedMobileClientId;
  if (!mobileClientIdPromise) {
    mobileClientIdPromise = Storage.getItem(MOBILE_CLIENT_ID_STORAGE_KEY)
      .then((saved) => {
        const trimmed = (saved ?? "").trim();
        if (trimmed) {
          cachedMobileClientId = trimmed;
          return trimmed;
        }
        const fresh = makeFreshMobileClientId();
        cachedMobileClientId = fresh;
        void Storage.setItem(MOBILE_CLIENT_ID_STORAGE_KEY, fresh).catch(() => undefined);
        return fresh;
      })
      .catch(() => {
        const fresh = cachedMobileClientId ?? makeFreshMobileClientId();
        cachedMobileClientId = fresh;
        return fresh;
      });
  }
  return mobileClientIdPromise;
}

function getMobileClientIdentitySync(): { id: string; name: string; platform: string } {
  // Kick off async hydration without overwriting persisted storage before read finishes
  void ensureMobileClientId();
  const plat = detectPlatform();
  const name = plat === "ios" ? "iPhone" : plat === "android" ? "Android Phone" : "Stoa Mobile";
  return { id: cachedMobileClientId ?? "mob-pending", name, platform: plat };
}

async function getMobileClientIdentity(): Promise<{ id: string; name: string; platform: string }> {
  const id = await ensureMobileClientId();
  const plat = detectPlatform();
  const name = plat === "ios" ? "iPhone" : plat === "android" ? "Android Phone" : "Stoa Mobile";
  return { id, name, platform: plat };
}

export class RemoteHttpError extends Error {
  readonly status: number;
  constructor(status: number, message?: string) {
    super(message ?? `Desktop bridge HTTP ${status}`);
    this.name = "RemoteHttpError";
    this.status = status;
  }
}

const REMOTE_KEYCHAIN_ACCOUNT = "remote-desktop-pair";
const CUSTOM_RELAY_KEYCHAIN_ACCOUNT = "custom-relay-url";

export interface RemoteDesktopConfig {
  id: string;
  name: string;
  url: string;
  token: string;
  e2eeKey?: string;
}

export interface SavedRemoteDevicesState {
  devices: RemoteDesktopConfig[];
  activeId: string | null;
}

export interface RemoteScreenFrame {
  dataUrl: string;
  width: number;
  height: number;
  ts: number;
  error?: string;
}

export interface RemoteScreenInputPayload {
  action: "click" | "double_click" | "right_click" | "scroll" | "type" | "key" | "wake";
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  text?: string;
  key?: string;
  modifiers?: string[];
}

export async function loadSavedCustomRelayUrl(): Promise<string> {
  try {
    return (await loadCloudApiKeySecure(CUSTOM_RELAY_KEYCHAIN_ACCOUNT)).trim();
  } catch {
    return "";
  }
}

export async function saveCustomRelayUrl(url: string): Promise<void> {
  await saveCloudApiKeySecure(url.trim(), CUSTOM_RELAY_KEYCHAIN_ACCOUNT);
}

/**
 * Formats a relay or LAN URL for display without leaking any `?key=` secret.
 */
export function formatDisplayRemoteHost(raw: string): {
  host: string;
  isRelay: boolean;
  hasSecret: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { host: "", isRelay: false, hasSecret: false };
  try {
    const u = new URL(trimmed);
    const hasSecret = Boolean((u.searchParams.get("key") ?? "").trim());
    const isRelay = u.protocol === "https:" || u.pathname.includes("/room/");
    return { host: u.host || trimmed, isRelay, hasSecret };
  } catch {
    return { host: trimmed, isRelay: trimmed.includes("/room/"), hasSecret: false };
  }
}

function makeDeviceId(url: string): string {
  const host = formatDisplayRemoteHost(url).host || "desktop";
  return `dev-${host}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function loadSavedRemoteDevices(): Promise<SavedRemoteDevicesState> {
  try {
    const raw = await loadCloudApiKeySecure(REMOTE_KEYCHAIN_ACCOUNT);
    if (!raw) return { devices: [], activeId: null };
    const parsed = JSON.parse(raw) as Partial<SavedRemoteDevicesState> & Partial<RemoteDesktopConfig>;
    // Multi-device format
    if (Array.isArray(parsed.devices)) {
      const devices = parsed.devices
        .filter((d): d is RemoteDesktopConfig => Boolean(d && d.url && d.token))
        .map((d) => ({
          id: d.id || makeDeviceId(d.url),
          name: d.name?.trim() || formatDisplayRemoteHost(d.url).host || "Desktop",
          url: d.url,
          token: d.token,
          ...(d.e2eeKey ? { e2eeKey: d.e2eeKey } : {}),
        }));
      const activeId =
        parsed.activeId && devices.some((d) => d.id === parsed.activeId)
          ? parsed.activeId
          : (devices[0]?.id ?? null);
      return { devices, activeId };
    }
    // Backward-compatible migration from single-device `{ url, token }`
    if (parsed.url && parsed.token) {
      const migrated: RemoteDesktopConfig = {
        id: parsed.id || makeDeviceId(parsed.url),
        name: parsed.name?.trim() || formatDisplayRemoteHost(parsed.url).host || "Desktop",
        url: parsed.url,
        token: parsed.token,
      };
      return { devices: [migrated], activeId: migrated.id };
    }
    return { devices: [], activeId: null };
  } catch {
    return { devices: [], activeId: null };
  }
}

export async function saveRemoteDevices(
  devices: RemoteDesktopConfig[],
  activeId: string | null,
): Promise<void> {
  if (devices.length === 0) {
    await saveCloudApiKeySecure("", REMOTE_KEYCHAIN_ACCOUNT);
    return;
  }
  const payload: SavedRemoteDevicesState = { devices, activeId };
  await saveCloudApiKeySecure(JSON.stringify(payload), REMOTE_KEYCHAIN_ACCOUNT);
}

export async function loadSavedRemoteDesktop(): Promise<RemoteDesktopConfig | null> {
  const { devices, activeId } = await loadSavedRemoteDevices();
  return devices.find((d) => d.id === activeId) ?? devices[0] ?? null;
}

export async function saveRemoteDesktopConfig(cfg: RemoteDesktopConfig | null): Promise<void> {
  if (!cfg) {
    await saveRemoteDevices([], null);
    return;
  }
  const existing = await loadSavedRemoteDevices();
  const idx = existing.devices.findIndex((d) => d.id === cfg.id || d.url === cfg.url);
  const next =
    idx >= 0
      ? existing.devices.map((d, i) => (i === idx ? cfg : d))
      : [cfg, ...existing.devices];
  await saveRemoteDevices(next, cfg.id);
}

/**
 * Parses a desktop pairing link (`stoa://pair?url=...&token=...&name=MacBook-Pro`)
 * with zero regex. Only accepts http:// or https:// target URLs.
 */
export function parsePairingLink(raw: string): RemoteDesktopConfig | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol === "stoa:" && (u.hostname === "pair" || u.pathname === "/pair")) {
      const targetUrl = (u.searchParams.get("url") ?? "").trim();
      const token = (u.searchParams.get("token") ?? "").trim();
      if (!targetUrl || !token || !/^https?:\/\//i.test(targetUrl)) return null;
      let cleanUrl = targetUrl;
      while (cleanUrl.endsWith("/")) cleanUrl = cleanUrl.slice(0, -1);
      const rawName = (u.searchParams.get("name") ?? "").trim();
      const rawE2ee = (u.searchParams.get("e2ee") ?? "").trim();
      const fallbackName = formatDisplayRemoteHost(cleanUrl).host || "Desktop";
      return {
        id: makeDeviceId(cleanUrl),
        name: rawName || fallbackName,
        url: cleanUrl,
        token,
        ...(rawE2ee ? { e2eeKey: rawE2ee } : {}),
      };
    }
  } catch {
    // not a valid URL
  }
  return null;
}

function splitRemoteUrl(raw: string): { base: string; key: string } {
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    const key = (u.searchParams.get("key") ?? "").trim();
    u.search = "";
    let base = u.toString();
    while (base.endsWith("/")) base = base.slice(0, -1);
    return { base, key };
  } catch {
    let base = trimmed;
    while (base.endsWith("/")) base = base.slice(0, -1);
    return { base, key: "" };
  }
}

export function isRelayRoomUrl(url: string): boolean {
  return splitRemoteUrl(url).base.includes("/room/");
}

function toRelayWsUrl(cfg: RemoteDesktopConfig): string {
  const { base, key } = splitRemoteUrl(cfg.url);
  const wsBase = base.startsWith("https://")
    ? `wss://${base.slice("https://".length)}`
    : base.startsWith("http://")
      ? `ws://${base.slice("http://".length)}`
      : base;
  const ident = getMobileClientIdentitySync();
  const keyParam = key ? `&key=${encodeURIComponent(key)}` : "";
  return `${wsBase}/stoa/v1/ws?role=mobile&token=${encodeURIComponent(cfg.token)}&clientId=${encodeURIComponent(ident.id)}&deviceName=${encodeURIComponent(ident.name)}&platform=${encodeURIComponent(ident.platform)}${keyParam}`;
}

let activeMobileWs: WebSocket | null = null;
let activeMobileWsUrl: string | null = null;
const screenFrameListeners = new Set<(frame: RemoteScreenFrame) => void>();

export function subscribeRemoteScreenFrames(cb: (frame: RemoteScreenFrame) => void): () => void {
  screenFrameListeners.add(cb);
  return () => {
    screenFrameListeners.delete(cb);
  };
}

export function connectRemoteDesktopWs(
  cfg: RemoteDesktopConfig,
  handlers: {
    onStatus: (online: boolean, state: RemoteDesktopSnapshot | null) => void;
    onConnectionChange?: (connected: boolean) => void;
    onRevoked?: (reason: "revoked" | "unauthorized") => void;
  },
): () => void {
  let closed = false;
  let sock: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = 1500;

  const clearTimers = () => {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (pongTimer) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const openSocket = () => {
    if (closed) return;
    void ensureMobileClientId()
      .catch(() => undefined)
      .then(() => {
        if (closed) return;
        openSocketReady();
      });
  };

  const openSocketReady = () => {
    if (closed) return;
    try {
      const ws = new WebSocket(toRelayWsUrl(cfg));
      sock = ws;
      ws.addEventListener("open", () => {
        if (closed) {
          ws.close();
          return;
        }
        activeMobileWs = ws;
        activeMobileWsUrl = cfg.url;
        handlers.onConnectionChange?.(true);
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws.readyState === 1) {
            try {
              ws.send("ping");
              if (pongTimer) clearTimeout(pongTimer);
              pongTimer = setTimeout(() => {
                try {
                  ws.close();
                } catch {
                  // ignore
                }
              }, 10_000);
            } catch {
              // ignore
            }
          }
        }, 30000);
      });
      ws.addEventListener("message", (ev) => {
        if (pongTimer) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        if (closed) return;
        backoffMs = 1500;
        const data = "data" in ev ? (ev as { data?: unknown }).data : undefined;
        const raw = typeof data === "string" ? data : "";
        if (!raw || raw === "pong") return;
        try {
          const msg = JSON.parse(raw) as {
            type?: string;
            ok?: boolean;
            state?: RemoteDesktopSnapshot | { type?: string; iv?: string; ct?: string } | null;
            iv?: string;
            ct?: string;
            kind?: string;
            dataUrl?: string;
            width?: number;
            height?: number;
            ts?: number;
            error?: string;
          };
          if (msg.type === "status") {
            const st = msg.state;
            if (
              st &&
              typeof st === "object" &&
              "type" in st &&
              st.type === "e2ee" &&
              cfg.e2eeKey
            ) {
              void decryptE2eeJson<RemoteDesktopSnapshot>(st, cfg.e2eeKey, { allowStale: true }).then((plain) => {
                if (!closed) handlers.onStatus(Boolean(msg.ok), plain);
              });
            } else if (!cfg.e2eeKey) {
              handlers.onStatus(Boolean(msg.ok), (st as RemoteDesktopSnapshot | null) ?? null);
            } else {
              // Strict E2EE: drop plaintext state payloads when E2EE key is configured
              handlers.onStatus(Boolean(msg.ok), null);
            }
          } else if (msg.type === "e2ee" && msg.iv && msg.ct && cfg.e2eeKey) {
            void decryptE2eeJson<Record<string, unknown>>(msg, cfg.e2eeKey).then((plain) => {
              if (closed || !plain) return;
              if (msg.kind === "screen_frame" || plain.type === "screen_frame") {
                const frame: RemoteScreenFrame = {
                  dataUrl: typeof plain.dataUrl === "string" ? plain.dataUrl : "",
                  width: typeof plain.width === "number" ? plain.width : 0,
                  height: typeof plain.height === "number" ? plain.height : 0,
                  ts: typeof plain.ts === "number" ? plain.ts : Date.now(),
                  error: typeof plain.error === "string" ? plain.error : undefined,
                };
                for (const cb of screenFrameListeners) cb(frame);
              } else {
                handlers.onStatus(true, plain as unknown as RemoteDesktopSnapshot);
              }
            });
          } else if (msg.type === "screen_frame" && !cfg.e2eeKey) {
            const frame: RemoteScreenFrame = {
              dataUrl: typeof msg.dataUrl === "string" ? msg.dataUrl : "",
              width: typeof msg.width === "number" ? msg.width : 0,
              height: typeof msg.height === "number" ? msg.height : 0,
              ts: typeof msg.ts === "number" ? msg.ts : Date.now(),
              error: typeof msg.error === "string" ? msg.error : undefined,
            };
            for (const cb of screenFrameListeners) cb(frame);
          }
        } catch {
          // ignore malformed WS payload
        }
      });
      const onDisconnect = () => {
        clearTimers();
        if (activeMobileWs === ws) {
          activeMobileWs = null;
          activeMobileWsUrl = null;
        }
        if (sock === ws) sock = null;
        if (closed) return;
        handlers.onConnectionChange?.(false);
        const jitter = Math.floor(Math.random() * 400);
        const wait = backoffMs + jitter;
        backoffMs = Math.min(backoffMs * 2, 20000);
        retryTimer = setTimeout(openSocket, wait);
      };
      ws.addEventListener("close", (ev) => {
        const code =
          ev && typeof ev === "object" && "code" in ev
            ? Number((ev as { code?: unknown }).code)
            : 0;
        if (code === 4003 || code === 4001) {
          closed = true;
          clearTimers();
          if (activeMobileWs === ws) {
            activeMobileWs = null;
            activeMobileWsUrl = null;
          }
          handlers.onConnectionChange?.(false);
          handlers.onRevoked?.(code === 4003 ? "revoked" : "unauthorized");
          return;
        }
        onDisconnect();
      });
      ws.addEventListener("error", () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
    } catch {
      if (!closed) {
        handlers.onConnectionChange?.(false);
        const wait = backoffMs;
        backoffMs = Math.min(backoffMs * 2, 20000);
        retryTimer = setTimeout(openSocket, wait);
      }
    }
  };

  openSocket();

  return () => {
    closed = true;
    clearTimers();
    if (sock) {
      if (activeMobileWs === sock) {
        activeMobileWs = null;
        activeMobileWsUrl = null;
      }
      try {
        sock.close();
      } catch {
        // ignore
      }
      sock = null;
    }
  };
}

function trySendOverWs(cfg: RemoteDesktopConfig, payload: Record<string, unknown>): boolean {
  if (!activeMobileWs || activeMobileWs.readyState !== 1 || activeMobileWsUrl !== cfg.url) {
    return false;
  }
  const sock = activeMobileWs;
  if (cfg.e2eeKey) {
    void encryptE2eeJson(payload, cfg.e2eeKey, "command")
      .then((env) => {
        if (sock.readyState === 1) sock.send(JSON.stringify(env));
      })
      .catch(() => undefined);
    return true;
  }
  try {
    sock.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

async function fetchRemoteJson<T>(
  cfg: RemoteDesktopConfig,
  path: string,
  init?: RequestInit,
  timeoutMs = 5000,
): Promise<T> {
  const { base, key } = splitRemoteUrl(cfg.url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const ident = await getMobileClientIdentity();
  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "X-Stoa-Client-Id": ident.id,
        "X-Stoa-Device-Name": ident.name,
        "X-Stoa-Platform": ident.platform,
        ...(key ? { "X-Relay-Secret": key } : {}),
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new RemoteHttpError(res.status, `Desktop bridge HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function pairDesktopByRelayCode(
  rawCode: string,
  customRelayOrigin?: string,
): Promise<RemoteDesktopConfig> {
  const cleanCode = rawCode.replace(/\D/g, "").slice(0, 6);
  if (cleanCode.length !== 6) {
    throw new Error("Please enter the 6-digit pairing code shown on desktop");
  }
  const { base, key } = splitRemoteUrl((customRelayOrigin || DEFAULT_RELAY_ORIGIN).trim());
  if (!base) {
    throw new Error("Relay origin is not configured");
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${base}/pair/claim`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-Relay-Secret": key } : {}),
      },
      body: JSON.stringify({ code: cleanCode }),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        if (errJson.error?.message) msg = errJson.error.message;
      } catch {
        // ignore
      }
      throw new RemoteHttpError(res.status, msg);
    }
    const data = (await res.json()) as {
      ok?: boolean;
      roomId?: string;
      token?: string;
      name?: string;
      e2eeKey?: string;
    };
    if (!data.ok || !data.roomId || !data.token) {
      throw new Error("Invalid pairing response from Relay");
    }
    const keySuffix = key ? `?key=${encodeURIComponent(key)}` : "";
    const roomUrl = `${base}/room/${data.roomId}${keySuffix}`;
    return {
      id: makeDeviceId(roomUrl),
      name: data.name?.trim() || "Desktop",
      url: roomUrl,
      token: data.token,
      ...(data.e2eeKey ? { e2eeKey: data.e2eeKey } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pairDesktopByPin(
  rawHost: string,
  rawPin: string,
): Promise<RemoteDesktopConfig> {
  const cleanHost = rawHost.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  const cleanPin = rawPin.replace(/\D/g, "").slice(0, 6);
  if (!cleanHost) {
    throw new Error("Please enter your computer's IP address (e.g. 192.168.1.10)");
  }
  if (cleanPin.length !== 6) {
    throw new Error("Please enter the 6-digit pairing code shown on desktop");
  }
  const hasPort = /:\d+$/.test(cleanHost);
  const base = `http://${hasPort ? cleanHost : `${cleanHost}:11435`}`;
  const ident = await getMobileClientIdentity();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${base}/stoa/v1/pair-pin`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Stoa-Client-Id": ident.id,
        "X-Stoa-Device-Name": ident.name,
        "X-Stoa-Platform": ident.platform,
      },
      body: JSON.stringify({ pin: cleanPin }),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        if (errJson.error?.message) msg = errJson.error.message;
      } catch {
        // ignore
      }
      throw new RemoteHttpError(res.status, msg);
    }
    const data = (await res.json()) as {
      ok?: boolean;
      token?: string;
      name?: string;
      e2eeKey?: string;
    };
    if (!data.ok || !data.token) {
      throw new Error("Desktop returned an invalid pairing response");
    }
    return {
      id: makeDeviceId(base),
      name: data.name?.trim() || cleanHost,
      url: base,
      token: data.token,
      ...(data.e2eeKey ? { e2eeKey: data.e2eeKey } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRemoteDesktopStatus(
  cfg: RemoteDesktopConfig,
): Promise<{
  ok: boolean;
  lanIp: string | null;
  state: RemoteDesktopSnapshot | null;
  rttMs?: number;
}> {
  const t0 = Date.now();
  const res = await fetchRemoteJson<{
    ok: boolean;
    lanIp: string | null;
    state: RemoteDesktopSnapshot | { type?: string; iv?: string; ct?: string } | null;
  }>(cfg, "/stoa/v1/status", { method: "GET" }, 4000);
  let state: RemoteDesktopSnapshot | null = null;
  if (
    res.state &&
    typeof res.state === "object" &&
    "type" in res.state &&
    res.state.type === "e2ee" &&
    cfg.e2eeKey
  ) {
    state = await decryptE2eeJson<RemoteDesktopSnapshot>(res.state, cfg.e2eeKey, { allowStale: true });
  } else if (!cfg.e2eeKey) {
    state = (res.state as RemoteDesktopSnapshot | null) ?? null;
  }
  return { ok: res.ok, lanIp: res.lanIp, state, rttMs: Math.max(1, Date.now() - t0) };
}

export async function sendRemotePrompt(
  cfg: RemoteDesktopConfig,
  text: string,
  sessionId?: string,
): Promise<void> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "prompt", text, sessionId })) {
    return;
  }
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
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "approval", decision, feedback })) {
    return;
  }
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
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "abort" })) {
    return;
  }
  await fetchRemoteJson(cfg, "/stoa/v1/abort", { method: "POST" }, 4000);
}

export async function selectRemoteDesktopModel(
  cfg: RemoteDesktopConfig,
  modelId: string,
): Promise<void> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "select_model", modelId })) {
    return;
  }
  await fetchRemoteJson(
    cfg,
    "/stoa/v1/select-model",
    { method: "POST", body: JSON.stringify({ modelId }) },
    5000,
  );
}

export async function setRemoteDesktopPermission(
  cfg: RemoteDesktopConfig,
  mode: "readonly" | "ask" | "auto",
): Promise<void> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "set_permission", mode })) {
    return;
  }
  await fetchRemoteJson(
    cfg,
    "/stoa/v1/set-permission",
    { method: "POST", body: JSON.stringify({ mode }) },
    5000,
  );
}

export async function setRemoteDesktopAutoRoute(
  cfg: RemoteDesktopConfig,
  enabled: boolean,
): Promise<void> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "set_auto_route", enabled })) {
    return;
  }
  await fetchRemoteJson(
    cfg,
    "/stoa/v1/set-auto-route",
    { method: "POST", body: JSON.stringify({ enabled }) },
    5000,
  );
}

export async function setRemoteDesktopTurnOptions(
  cfg: RemoteDesktopConfig,
  opts: { webSearchEnabled?: boolean; enableThinking?: boolean },
): Promise<void> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "set_turn_options", ...opts })) {
    return;
  }
  await fetchRemoteJson(
    cfg,
    "/stoa/v1/set-turn-options",
    { method: "POST", body: JSON.stringify(opts) },
    5000,
  );
}

export async function createRemoteDesktopSession(cfg: RemoteDesktopConfig): Promise<void> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "new_session" })) {
    return;
  }
  await fetchRemoteJson(cfg, "/stoa/v1/new-session", { method: "POST" }, 5000);
}

export function sendRemoteScreenControl(
  cfg: RemoteDesktopConfig,
  action: "start" | "stop" | "snapshot",
): void {
  if (isRelayRoomUrl(cfg.url)) {
    trySendOverWs(cfg, { type: "screen_control", action });
  }
}

export async function fetchRemoteScreenFrame(cfg: RemoteDesktopConfig): Promise<RemoteScreenFrame> {
  return fetchRemoteJson<RemoteScreenFrame>(cfg, "/stoa/v1/screen/frame", { method: "GET" }, 6000);
}

export async function sendRemoteScreenInput(
  cfg: RemoteDesktopConfig,
  payload: RemoteScreenInputPayload,
): Promise<{ ok: boolean; error?: string }> {
  if (isRelayRoomUrl(cfg.url) && trySendOverWs(cfg, { type: "screen_input", ...payload })) {
    return { ok: true };
  }
  return fetchRemoteJson<{ ok: boolean; error?: string }>(
    cfg,
    "/stoa/v1/screen/input",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    5000,
  );
}
