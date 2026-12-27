import { Storage } from "nsh";
import { decryptE2eeJson, type E2eeEnvelope, encryptE2eeJson } from "./e2ee";
import type { RemoteDesktopSnapshot } from "./gateway";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";
import { PinPairError, pairWithPin } from "./pin-pairing";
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
  /** The relay's or desktop's own name for the refusal, when it gave one. */
  readonly code: string;
  constructor(status: number, message?: string, code = "") {
    super(message ?? `Desktop bridge HTTP ${status}`);
    this.name = "RemoteHttpError";
    this.status = status;
    this.code = code;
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

export function splitRemoteUrl(raw: string): { base: string; key: string } {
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

function toBase64Url(value: string): string {
  const binary = Array.from(new TextEncoder().encode(value), (b) => String.fromCharCode(b)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toRelayWsTarget(cfg: RemoteDesktopConfig): { url: string; protocols: string[] } {
  const { base, key } = splitRemoteUrl(cfg.url);
  const wsBase = base.startsWith("https://")
    ? `wss://${base.slice("https://".length)}`
    : base.startsWith("http://")
      ? `ws://${base.slice("http://".length)}`
      : base;
  const ident = getMobileClientIdentitySync();
  // Credentials travel as subprotocols: URLs end up in access logs, headers do not.
  const protocols = [
    "stoa.v2",
    `auth.${toBase64Url(cfg.token)}`,
    ...(key ? [`key.${toBase64Url(key)}`] : []),
  ];
  const url = `${wsBase}/stoa/v1/ws?role=mobile&clientId=${encodeURIComponent(ident.id)}&deviceName=${encodeURIComponent(ident.name)}&platform=${encodeURIComponent(ident.platform)}`;
  return { url, protocols };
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

/** Why a phone cannot reach its desktop through the relay. */
export type RemoteProblem =
  | "desktop_offline"
  | "relay_secret"
  | "not_configured"
  | "credentials"
  | "revoked"
  | "room_closed"
  | "not_relay"
  | "unreachable";

/** Reads the reason out of a failed status request, for relays with and without refusal codes. */
export function remoteProblemOf(err: unknown): RemoteProblem {
  if (!(err instanceof RemoteHttpError)) return "unreachable";
  const { code, status } = err;
  if (code === "relay_secret" || code === "not_configured" || code === "credentials") return code;
  if (code === "revoked" || code === "room_closed") return code;
  if (status === 401) return "credentials";
  if (status === 403) return "relay_secret";
  if (status === 410) return "room_closed";
  if (status === 503) return "not_configured";
  return status === 404 ? "not_relay" : "unreachable";
}

export function connectRemoteDesktopWs(
  cfg: RemoteDesktopConfig,
  handlers: {
    onStatus: (online: boolean, state: RemoteDesktopSnapshot | null) => void;
    onConnectionChange?: (connected: boolean) => void;
    onRevoked?: (reason: "revoked" | "unauthorized") => void;
    /** What keeps the phone from its desktop while it goes on trying; null once that is over. */
    onProblem?: (problem: RemoteProblem | null) => void;
  },
): () => void {
  let closed = false;
  let sock: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = 1500;
  let statusQueue: Promise<void> = Promise.resolve();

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

  const giveUp = (reason: "revoked" | "unauthorized") => {
    closed = true;
    clearTimers();
    handlers.onRevoked?.(reason);
  };

  /** A refused WebSocket does not say why, so the same question is asked over HTTP. */
  const explainFailure = async () => {
    let problem: RemoteProblem = "unreachable";
    try {
      await fetchRemoteJson(cfg, "/stoa/v1/status", { method: "GET" }, 6000);
      // Refused a moment ago, answered now: the next attempt will tell
      return;
    } catch (err) {
      problem = remoteProblemOf(err);
    }
    if (closed || activeMobileWsUrl === cfg.url) return;
    if (problem === "revoked") giveUp("revoked");
    else if (problem === "room_closed") giveUp("unauthorized");
    else handlers.onProblem?.(problem);
  };

  const openSocketReady = () => {
    if (closed) return;
    try {
      const target = toRelayWsTarget(cfg);
      const ws = new WebSocket(target.url, target.protocols);
      sock = ws;
      let opened = false;
      ws.addEventListener("open", () => {
        opened = true;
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
            id?: string;
            ok?: boolean;
            state?: E2eeEnvelope | null;
            iv?: string;
            ct?: string;
            kind?: string;
          };
          if (msg.type === "status") {
            const online = Boolean(msg.ok);
            // One after another, so a small update cannot overtake the larger one before it
            statusQueue = statusQueue.then(async () => {
              const state = await openRemoteState(cfg, msg.state);
              if (closed) return;
              handlers.onProblem?.(online ? null : "desktop_offline");
              handlers.onStatus(online, state);
            }).catch(() => undefined);
          } else if (msg.type === "undelivered" && msg.id) {
            pendingCommands.get(msg.id)?.undelivered();
          } else if (msg.type === "e2ee" && msg.kind === "ack" && cfg.e2eeKey) {
            void decryptE2eeJson<CommandAck>(msg, cfg.e2eeKey, "ack", {
              // The id ties it to one command, and a wrong clock must still produce a clear refusal
              allowStale: true,
            }).then((ack) => {
              if (!ack) return;
              rememberRun(cfg, ack);
              pendingCommands.get(ack.id)?.answered({
                ok: ack.ok === true,
                error: ack.error,
                stale: ack.stale === true,
              });
            });
          } else if (msg.type === "e2ee" && msg.kind === "screen_frame") {
            void openRemoteFrame(cfg, msg).then((frame) => {
              if (closed || !frame) return;
              for (const cb of screenFrameListeners) cb(frame);
            });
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
        if (!opened) void explainFailure();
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
          if (activeMobileWs === ws) {
            activeMobileWs = null;
            activeMobileWsUrl = null;
          }
          handlers.onConnectionChange?.(false);
          giveUp(code === 4003 ? "revoked" : "unauthorized");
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

/** State the desktop did not encrypt for this phone is dropped, never shown. */
async function openRemoteState(
  cfg: RemoteDesktopConfig,
  envelope: E2eeEnvelope | null | undefined,
): Promise<RemoteDesktopSnapshot | null> {
  if (!envelope || !cfg.e2eeKey) return null;
  const state = await decryptE2eeJson<RemoteDesktopSnapshot & { _epoch?: string }>(
    envelope,
    cfg.e2eeKey,
    "state",
    { allowStale: true },
  );
  if (state) rememberRun(cfg, state);
  return state;
}

/** The desktop gateway's current run, by encryption key. A command names it, so none outlives a restart. */
const desktopRuns = new Map<string, string>();

function rememberRun(cfg: RemoteDesktopConfig, message: { _epoch?: string }): void {
  if (cfg.e2eeKey && message._epoch) desktopRuns.set(cfg.e2eeKey, message._epoch);
}

async function openRemoteFrame(
  cfg: RemoteDesktopConfig,
  envelope: { iv?: string; ct?: string },
): Promise<RemoteScreenFrame | null> {
  if (!cfg.e2eeKey) return null;
  const plain = await decryptE2eeJson<Record<string, unknown>>(envelope, cfg.e2eeKey, "screen_frame");
  if (!plain) return null;
  return {
    dataUrl: typeof plain.dataUrl === "string" ? plain.dataUrl : "",
    width: typeof plain.width === "number" ? plain.width : 0,
    height: typeof plain.height === "number" ? plain.height : 0,
    ts: typeof plain.ts === "number" ? plain.ts : Date.now(),
    error: typeof plain.error === "string" ? plain.error : undefined,
  };
}

interface CommandResult {
  ok: boolean;
  error?: string;
  /** Refused only because the desktop restarted; its answer named the new run. */
  stale?: boolean;
}

interface CommandAck extends CommandResult {
  id: string;
  _epoch?: string;
}

const COMMAND_ACK_TIMEOUT_MS = 10_000;
/** Commands sent through the relay that wait for the desktop's answer, by envelope iv. */
const pendingCommands = new Map<
  string,
  { answered: (result: CommandResult) => void; undelivered: () => void }
>();

/** Sends one command to the paired desktop, always encrypted: through the relay socket, or by HTTP on LAN. */
async function sendRemoteCommand(
  cfg: RemoteDesktopConfig,
  payload: Record<string, unknown> & { type: string },
): Promise<{ ok: boolean; error?: string }> {
  if (!cfg.e2eeKey) {
    throw new Error("This pairing has no encryption key. Pair again with a new link from the desktop.");
  }
  let result = await deliverCommand(cfg, cfg.e2eeKey, payload);
  if (result.stale) result = await deliverCommand(cfg, cfg.e2eeKey, payload);
  if (!result.ok) {
    throw new Error(
      result.error || "The desktop refused this command. Check that both devices show the right time.",
    );
  }
  return { ok: true };
}

async function deliverCommand(
  cfg: RemoteDesktopConfig,
  e2eeKey: string,
  payload: Record<string, unknown>,
): Promise<CommandResult> {
  // Without a known run the desktop refuses once and names it
  const _epoch = desktopRuns.get(e2eeKey) ?? "";
  const envelope = await encryptE2eeJson({ ...payload, _epoch }, e2eeKey, "command");
  const body = JSON.stringify(envelope);
  if (!isRelayRoomUrl(cfg.url)) {
    const res = await requestRemote(cfg, "/stoa/v1/command", { method: "POST", body }, 6000);
    if (res.status === 409) {
      const ack = await decryptE2eeJson<CommandAck>(await res.json(), e2eeKey, "ack", {
        allowStale: true,
      });
      if (ack?.id === envelope.iv) {
        rememberRun(cfg, ack);
        return { ok: false, error: ack.error, stale: ack.stale === true };
      }
    }
    if (!res.ok) throw await toRemoteHttpError(res);
    return (await res.json()) as CommandResult;
  }
  if (!activeMobileWs || activeMobileWs.readyState !== 1 || activeMobileWsUrl !== cfg.url) {
    throw new Error("Not connected to the desktop. Try again once the connection is back.");
  }
  const ws = activeMobileWs;
  return new Promise<CommandResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCommands.delete(envelope.iv);
      reject(new Error("The desktop did not confirm. Check it before sending again."));
    }, COMMAND_ACK_TIMEOUT_MS);
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      pendingCommands.delete(envelope.iv);
      finish();
    };
    pendingCommands.set(envelope.iv, {
      answered: (res) => settle(() => resolve(res)),
      undelivered: () => settle(() => reject(new Error("The desktop is offline."))),
    });
    ws.send(body);
  });
}

async function toRemoteHttpError(res: Response): Promise<RemoteHttpError> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: unknown } } | null;
  const code = typeof body?.error?.code === "string" ? body.error.code : "";
  return new RemoteHttpError(res.status, `Desktop bridge HTTP ${res.status}`, code);
}

async function fetchRemoteJson<T>(
  cfg: RemoteDesktopConfig,
  path: string,
  init?: RequestInit,
  timeoutMs = 5000,
): Promise<T> {
  const res = await requestRemote(cfg, path, init, timeoutMs);
  if (!res.ok) throw await toRemoteHttpError(res);
  return (await res.json()) as T;
}

async function requestRemote(
  cfg: RemoteDesktopConfig,
  path: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const { base, key } = splitRemoteUrl(cfg.url);
  const ident = await getMobileClientIdentity();
  return fetch(`${base}${path}`, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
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
}

const PIN_REQUEST_TIMEOUT_MS = 8000;

/** Pairs over the same network with the 6-digit code. Rejects with `PinPairError`. */
export async function pairDesktopByPin(
  rawHost: string,
  rawPin: string,
): Promise<RemoteDesktopConfig> {
  const host = rawHost.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  const pin = rawPin.replace(/\D/g, "").slice(0, 6);
  if (!host) throw new PinPairError("host");
  if (pin.length !== 6) throw new PinPairError("code");
  const base = `http://${/:\d+$/.test(host) ? host : `${host}:11435`}`;
  const { name } = await getMobileClientIdentity();
  const secrets = await pairWithPin(async (body) => {
    let res: Response;
    try {
      res = await fetch(`${base}/stoa/v1/pair-pin`, {
        method: "POST",
        signal: AbortSignal.timeout(PIN_REQUEST_TIMEOUT_MS),
        headers: { "Content-Type": "application/json", "X-Stoa-Device-Name": name },
        body: JSON.stringify(body),
      });
    } catch {
      throw new PinPairError("unreachable");
    }
    const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, body: parsed ?? {} };
  }, pin);
  return {
    id: makeDeviceId(base),
    name: secrets.name.trim() || host,
    url: base,
    token: secrets.token,
    e2eeKey: secrets.e2eeKey,
  };
}

/** With the version already shown, an unchanged desktop answers without its state. */
export async function fetchRemoteDesktopStatus(
  cfg: RemoteDesktopConfig,
  knownVersion = "",
): Promise<{
  ok: boolean;
  lanIp: string | null;
  version?: string;
  state: RemoteDesktopSnapshot | null;
  rttMs?: number;
}> {
  const t0 = Date.now();
  const res = await fetchRemoteJson<{
    ok: boolean;
    lanIp: string | null;
    version?: string;
    state: E2eeEnvelope | null;
  }>(
    cfg,
    "/stoa/v1/status",
    { method: "GET", headers: knownVersion ? { "X-Stoa-State": knownVersion } : {} },
    4000,
  );
  const state = await openRemoteState(cfg, res.state);
  return { ok: res.ok, lanIp: res.lanIp, version: res.version, state, rttMs: Math.max(1, Date.now() - t0) };
}

export async function sendRemotePrompt(
  cfg: RemoteDesktopConfig,
  text: string,
  sessionId?: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "prompt", text, sessionId });
}

export async function sendRemoteApproval(
  cfg: RemoteDesktopConfig,
  approvalId: string,
  decision: "allow-once" | "allow-session" | "deny",
  feedback?: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "approval", approvalId, decision, feedback });
}

export async function sendRemoteAnswer(
  cfg: RemoteDesktopConfig,
  questionId: string,
  text: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "answer", questionId, text });
}

export async function sendRemoteAbort(cfg: RemoteDesktopConfig, sessionId: string): Promise<void> {
  await sendRemoteCommand(cfg, { type: "abort", sessionId });
}

export async function requestRemoteSession(
  cfg: RemoteDesktopConfig,
  sessionId: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "load_session", sessionId });
}

/** Asks for what a reply changed and made; it comes with the next state. */
export async function requestRemoteWork(
  cfg: RemoteDesktopConfig,
  sessionId: string,
  messageId: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "load_work", sessionId, messageId });
}

export async function selectRemoteDesktopModel(
  cfg: RemoteDesktopConfig,
  modelId: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "select_model", modelId });
}

export async function setRemoteDesktopPermission(
  cfg: RemoteDesktopConfig,
  mode: "readonly" | "ask",
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "set_permission", mode });
}

export async function setRemoteDesktopAutoRoute(
  cfg: RemoteDesktopConfig,
  enabled: boolean,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "set_auto_route", enabled });
}

export async function setRemoteDesktopTurnOptions(
  cfg: RemoteDesktopConfig,
  opts: { webSearchEnabled?: boolean; enableThinking?: boolean },
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "set_turn_options", ...opts });
}

/** Screen streaming exists on the relay only; on LAN the phone fetches frames itself. */
export function sendRemoteScreenControl(
  cfg: RemoteDesktopConfig,
  action: "start" | "stop" | "snapshot",
): void {
  if (!isRelayRoomUrl(cfg.url)) return;
  void sendRemoteCommand(cfg, { type: "screen_control", action }).catch(() => undefined);
}

export async function fetchRemoteScreenFrame(cfg: RemoteDesktopConfig): Promise<RemoteScreenFrame> {
  const envelope = await fetchRemoteJson<E2eeEnvelope>(
    cfg,
    "/stoa/v1/screen/frame",
    { method: "GET" },
    6000,
  );
  const frame = await openRemoteFrame(cfg, envelope);
  if (!frame) throw new Error("Could not decrypt the screen image. Pair with the desktop again.");
  return frame;
}

export async function sendRemoteScreenInput(
  cfg: RemoteDesktopConfig,
  payload: RemoteScreenInputPayload,
): Promise<{ ok: boolean; error?: string }> {
  return sendRemoteCommand(cfg, { type: "screen_input", ...payload });
}
