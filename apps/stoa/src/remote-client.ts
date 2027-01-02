import { Storage } from "nsh";
import { type CustomSkill, resolveExactSlashCommand } from "./commands";
import { decryptE2eeJson, type E2eeEnvelope, encryptE2eeJson } from "./e2ee";
import type { CommandAnswer, CommandRefusal, DesktopHostCapabilities, RemoteDesktopSnapshot } from "./gateway-protocol";
import { randomHex } from "./gateway-credentials";
import { tr, type I18nKey, type Locale } from "./i18n";
import {
  decodeKeychainJsonPayload,
  loadCloudApiKeySecure,
  saveCloudApiKeySecure,
  toAsciiSafeJson,
} from "./keychain";
import { PinPairError, pairWithPin } from "./pin-pairing";
import {
  heldOf,
  isNewerStateVersion,
  joinSessionParts,
  joinText,
  type RemoteIncomingCommand,
  type StreamedText,
} from "@stoa/core/protocol";
import { detectPlatform } from "./platform";
import type { ImageAttachment } from "./types";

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
    super(message ?? tr(locale, "remoteProblem.requestFailed", { status }));
    this.name = "RemoteHttpError";
    this.status = status;
    this.code = code;
  }
}

/** Nobody answered, so the command may have arrived all the same. */
export class UnconfirmedError extends Error {}

let locale: Locale = "en";
/** The language of the messages in the errors thrown here. */
export function setRemoteLocale(next: Locale): void {
  locale = next;
}

const REFUSAL_TEXT: Record<CommandRefusal, I18nKey> = {
  clock: "remoteProblem.clock",
  screen_off: "remote.screenOff",
  read_only: "remote.screenReadOnly",
  locked: "remote.screenLocked",
  too_long: "remoteProblem.tooLong",
  too_many_images: "remoteProblem.tooManyImages",
  images_too_large: "remoteProblem.imagesTooLarge",
  image_type: "remoteProblem.imageType",
  model_gone: "remoteProblem.modelGone",
  not_offered: "remoteProblem.notOffered",
  permission_locked: "remoteProblem.permissionLocked",
  unsupported: "remoteProblem.unsupported",
};
/** What desktops up to 0.1.5 say to a command they do not know. */
const OLD_DESKTOP_REFUSAL = "Command not allowed";
const refusalText = (code: string | undefined): string | undefined =>
  code && Object.hasOwn(REFUSAL_TEXT, code) ? tr(locale, REFUSAL_TEXT[code as CommandRefusal]) : undefined;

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
  hash?: string;
  unchanged?: boolean;
  error?: string;
  /** `screen_off`: the desktop stopped showing its screen. */
  code?: string;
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
    const parsed = JSON.parse(decodeKeychainJsonPayload(raw)) as Partial<SavedRemoteDevicesState>;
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
    return { devices: [], activeId: null };
  } catch {
    return { devices: [], activeId: null };
  }
}

export async function saveRemoteDevices(
  devices: RemoteDesktopConfig[],
  activeId: string | null,
): Promise<boolean> {
  if (devices.length === 0) {
    return await saveCloudApiKeySecure("", REMOTE_KEYCHAIN_ACCOUNT);
  }
  const payload: SavedRemoteDevicesState = { devices, activeId };
  return await saveCloudApiKeySecure(toAsciiSafeJson(payload), REMOTE_KEYCHAIN_ACCOUNT);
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

/** Reads the reason out of a failed status request. */
export function remoteProblemOf(err: unknown): RemoteProblem {
  if (!(err instanceof RemoteHttpError)) return "unreachable";
  const { code, status } = err;
  if (code === "relay_secret" || code === "not_configured" || code === "credentials") return code;
  if (code === "revoked" || code === "room_closed") return code;
  return status === 404 ? "not_relay" : "unreachable";
}

const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
/** TCP/TLS/WS handshake cap so a hung SYN on Wi-Fi↔5G handoff recovers fast instead of waiting 40s. */
const HANDSHAKE_TIMEOUT_MS = 6_000;
/** The first state may be 2 MB, and the answer to a ping waits behind it on a slow network. */
const FIRST_ANSWER_TIMEOUT_MS = 40_000;
/** Somebody is looking at the phone, and a socket that died in the background still counts as open. */
const RETURN_PONG_TIMEOUT_MS = 900;
/** After >=15s in background mobile OS/NAT usually dropped the TCP socket; race a spare almost immediately. */
const AWAY_FAST_PROBE_MS = 15_000;
const RETURN_AWAY_PONG_TIMEOUT_MS = 350;
/** First reconnect after a previously open socket drops (e.g. OS sleep kill): near-instant. */
const FIRST_DROP_RETRY_MS = 120;
const MIN_BACKOFF_MS = 800;
const MAX_BACKOFF_MS = 12_000;

/** Until the whole state comes, after a part could not be used. */
const ASK_ALL_AGAIN_MS = 5000;

/** One socket to the relay. */
interface RelayLink {
  ws: WebSocket;
  isOpen: boolean;
  hasState: boolean;
  pingedAt: number;
  pingTimer?: ReturnType<typeof setInterval>;
  answerTimer?: ReturnType<typeof setTimeout>;
}

export interface RemoteConnection {
  /** For the moment the app comes back to the foreground: tests the socket at once, and replaces a dead one. */
  check: (awayMs?: number) => void;
  /** Pauses background ping/retry churn while the app is not active without dropping an open socket. */
  pause?: () => void;
  close: () => void;
}

export function connectRemoteDesktopWs(
  cfg: RemoteDesktopConfig,
  handlers: {
    /** `isKept`: the relay kept it for phones that join, so it may be old; a fresh one follows. */
    onStatus: (online: boolean, state: RemoteDesktopSnapshot | null, isKept: boolean) => void;
    onConnectionChange?: (connected: boolean) => void;
    /** How long the relay took to answer the last ping. */
    onRoundTrip?: (ms: number) => void;
    onRevoked?: (reason: "revoked" | "unauthorized") => void;
    /** What keeps the phone from its desktop while it goes on trying; null once that is over. */
    onProblem?: (problem: RemoteProblem | null) => void;
  },
): RemoteConnection {
  let closed = false;
  let paused = false;
  let link: RelayLink | null = null;
  /** Opened because `link` is silent, which a slow network also causes: the first of the two to deliver stays. */
  let spare: RelayLink | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let backoffMs = MIN_BACKOFF_MS;
  let statusQueue: Promise<void> = Promise.resolve();
  const held: HeldRemoteState = {};
  /** The run of the desktop that was told that this app can put parts of a reply and of threads together. */
  let toldRun = "";
  let tellingRun = "";
  const tellPartsWork = async () => {
    const run = desktopRuns.get(cfg.e2eeKey ?? "") ?? "";
    if (!run || run === toldRun || run === tellingRun) return;
    tellingRun = run;
    try {
      await sendRemoteCommand(cfg, { type: "reads_parts", sessions: true, ...(await viewer()) });
      toldRun = run;
    } catch (err) {
      // An older desktop explicitly refuses (HTTP 400) and goes on sending everything; retry transient failures
      if (err instanceof RemoteHttpError && err.status === 400) toldRun = run;
    } finally {
      if (tellingRun === run) tellingRun = "";
    }
  };
  let askAgainTimer: ReturnType<typeof setTimeout> | undefined;
  const askForAll = async () => {
    if (closed || !held.isBehind || askAgainTimer !== undefined) return;
    askAgainTimer = setTimeout(() => {
      askAgainTimer = undefined;
      void askForAll();
    }, ASK_ALL_AGAIN_MS);
    const wish = { type: "reads_parts", sessions: true, resend: true, ...(await viewer()) };
    await sendRemoteCommand(cfg, wish).catch(() => undefined);
  };

  /** Ends a socket without waiting for its close event, which a dead network delays for minutes. */
  const end = (old: RelayLink | null) => {
    if (!old) return;
    clearInterval(old.pingTimer);
    clearTimeout(old.answerTimer);
    if (activeMobileWs === old.ws) {
      activeMobileWs = null;
      activeMobileWsUrl = null;
    }
    // Fail any in-flight commands written to this superseded/dead socket so callers don't stall 10s
    const lost = new UnconfirmedError(tr(locale, "remoteProblem.connectionLost"));
    for (const [id, pending] of pendingCommands) {
      if (pending.ws === old.ws) {
        pendingCommands.delete(id);
        pending.failed(lost);
      }
    }
    try {
      old.ws.close();
    } catch {
      // ignore already closed socket
    }
  };
  const endAll = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const old = [link, spare];
    link = null;
    spare = null;
    old.forEach(end);
  };
  const keepActive = (current: RelayLink) => {
    activeMobileWs = current.ws;
    activeMobileWsUrl = cfg.url;
  };
  /** Makes one of the two the only one. */
  const keepOnly = (kept: RelayLink) => {
    const other = kept === link ? spare : link;
    link = kept;
    spare = null;
    end(other);
    if (!kept.isOpen) return;
    keepActive(kept);
    if (!other?.isOpen) handlers.onConnectionChange?.(true);
  };

  const connectNow = () => {
    retryTimer = undefined;
    void ensureMobileClientId()
      .catch(() => undefined)
      .then(() => {
        if (closed || paused || link) return;
        link = openLink();
        if (!link) lose(false);
      });
  };

  const failPendingCommands = (reason: Error) => {
    for (const [id, pending] of pendingCommands) {
      pendingCommands.delete(id);
      pending.failed(reason);
    }
  };

  const lose = (wasOpen: boolean) => {
    clearTimeout(askAgainTimer);
    askAgainTimer = undefined;
    endAll();
    toldRun = "";
    // Fail in-flight commands immediately instead of hanging for the 10s ack timeout
    failPendingCommands(new UnconfirmedError(tr(locale, "remoteProblem.connectionLost")));
    handlers.onConnectionChange?.(false);
    if (paused) {
      // Do not escalate backoff or surface transient background failures while the phone is asleep;
      // check() reconnects at 0ms when the user brings the app back to the foreground.
      backoffMs = MIN_BACKOFF_MS;
      return;
    }
    if (!wasOpen) void explainFailure();
    const wait = wasOpen
      ? FIRST_DROP_RETRY_MS
      : backoffMs + Math.floor(Math.random() * 250);
    if (!wasOpen) backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    retryTimer = setTimeout(connectNow, wait);
  };

  const giveUp = (reason: "revoked" | "unauthorized") => {
    closed = true;
    failPendingCommands(new Error(tr(locale, "remoteProblem.pairingEnded")));
    endAll();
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

  const expectAnswer = (from: RelayLink, limitMs: number, onSilence: () => void) => {
    clearTimeout(from.answerTimer);
    from.answerTimer = setTimeout(() => {
      from.answerTimer = undefined;
      onSilence();
    }, limitMs);
  };
  const openSpare = () => {
    if (!link || spare) return;
    const next = openLink();
    if (next) spare = next;
    else lose(link.isOpen);
  };
  const ping = (to: RelayLink) => {
    to.pingedAt = Date.now();
    try {
      to.ws.send("ping");
    } catch {
      // It closed a moment ago, and its close event is on the way
    }
  };

  const receive = (from: RelayLink, raw: string) => {
    if (raw === "pong") {
      handlers.onRoundTrip?.(Math.max(1, Date.now() - from.pingedAt));
      return;
    }
    let msg: {
      type?: string;
      id?: string;
      ok?: boolean;
      limit?: number;
      state?: E2eeEnvelope | null;
      iv?: string;
      ct?: string;
      kind?: string;
    };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    if (msg.type === "status") {
      const online = Boolean(msg.ok);
      const isKept = !from.hasState;
      from.hasState = true;
      // One after another, so a small update cannot overtake the larger one before it
      statusQueue = statusQueue
        .then(async () => {
          const state = await openRemoteState(cfg, msg.state, held, isKept);
          if (closed) return;
          if (state) void tellPartsWork();
          void askForAll();
          handlers.onProblem?.(online ? null : "desktop_offline");
          handlers.onStatus(online, state, isKept);
        })
        .catch(() => undefined);
    } else if (msg.type === "undelivered" && msg.id) {
      pendingCommands.get(msg.id)?.failed(new Error(tr(locale, "remoteProblem.desktopOffline")));
    } else if (msg.type === "too_large") {
      // The relay did not read the message, so it cannot name it
      const limit = msg.limit ?? 0;
      for (const command of [...pendingCommands.values()]) {
        if (command.size > limit) command.failed(new Error(command.tooLarge));
      }
    } else if (msg.type === "rate_limited") {
      // Relay dropped the newest message before forwarding; fail only the latest pending command so earlier
      // already-forwarded commands (e.g. chat/approval/commit) can still receive their acks.
      const latest = [...pendingCommands.entries()].at(-1);
      if (latest) {
        const [id, command] = latest;
        pendingCommands.delete(id);
        command.failed(new RemoteHttpError(429, "Too many requests. Please wait a moment and try again."));
      }
    } else if (msg.type === "e2ee" && msg.kind === "ack" && cfg.e2eeKey) {
      void decryptE2eeJson<CommandAck>(msg, cfg.e2eeKey, "ack", {
        // The id ties it to one command, and a wrong clock must still produce a clear refusal
        allowStale: true,
      }).then((ack) => {
        if (!ack) return;
        rememberRun(cfg, ack);
        pendingCommands.get(ack.id)?.answered(ack);
      });
    } else if (msg.type === "e2ee" && msg.kind === "screen_frame") {
      if (screenFrameListeners.size === 0) return;
      void openRemoteFrame(cfg, msg).then((frame) => {
        if (closed || !frame) return;
        for (const cb of screenFrameListeners) cb(frame);
      });
    }
  };

  const openLink = (): RelayLink | null => {
    let ws: WebSocket;
    try {
      const target = toRelayWsTarget(cfg);
      ws = new WebSocket(target.url, target.protocols);
    } catch {
      return null;
    }
    const own: RelayLink = { ws, isOpen: false, hasState: false, pingedAt: 0 };
    const isLive = () => own === link || own === spare;
    // Short handshake timeout while CONNECTING; once open, upgrade to FIRST_ANSWER_TIMEOUT_MS for large state.
    expectAnswer(own, HANDSHAKE_TIMEOUT_MS, () => {
      if (own === spare && link) {
        spare = null;
        end(own);
        const last = link;
        expectAnswer(last, RETURN_PONG_TIMEOUT_MS, () => lose(last.isOpen));
      } else {
        lose(own.isOpen);
      }
    });
    ws.addEventListener("open", () => {
      if (!isLive()) return;
      own.isOpen = true;
      if (own === spare && link && !link.isOpen) {
        // Primary link was a frozen handshake from before backgrounding; promote spare immediately.
        keepOnly(own);
      } else if (own === link) {
        keepActive(own);
        handlers.onConnectionChange?.(true);
      }
      if (paused) {
        clearTimeout(own.answerTimer);
        own.answerTimer = undefined;
      } else {
        expectAnswer(own, FIRST_ANSWER_TIMEOUT_MS, () => lose(own.isOpen));
        ping(own);
      }
      own.pingTimer = setInterval(() => {
        if (paused) return;
        // One that still waits for an answer keeps its limit
        if (own.answerTimer === undefined) expectAnswer(own, PONG_TIMEOUT_MS, openSpare);
        ping(own);
      }, PING_INTERVAL_MS);
    });
    ws.addEventListener("message", (ev) => {
      if (!isLive()) return;
      if (spare) keepOnly(own);
      clearTimeout(own.answerTimer);
      own.answerTimer = undefined;
      backoffMs = MIN_BACKOFF_MS;
      if ("data" in ev && typeof ev.data === "string") receive(own, ev.data);
    });
    const onEnd = (code: unknown) => {
      if (!isLive()) return;
      if (code === 4003 || code === 4001) {
        handlers.onConnectionChange?.(false);
        giveUp(code === 4003 ? "revoked" : "unauthorized");
      } else if (own === link && spare) {
        keepOnly(spare);
        if (!link.isOpen) handlers.onConnectionChange?.(false);
      } else if (own === spare && link) {
        // Refused, while the first one may only be slow; keep grace window short so radio wake recovers fast
        spare = null;
        end(own);
        const last = link;
        expectAnswer(last, RETURN_PONG_TIMEOUT_MS, () => lose(last.isOpen));
      } else lose(own.isOpen);
    };
    let errorFallback: ReturnType<typeof setTimeout> | undefined;
    ws.addEventListener("close", (ev) => {
      if (errorFallback !== undefined) {
        clearTimeout(errorFallback);
        errorFallback = undefined;
      }
      onEnd("code" in ev ? ev.code : 0);
    });
    ws.addEventListener("error", () => {
      // Allow a subsequent `close` event to deliver 4001/4003 before falling back to generic error
      if (errorFallback === undefined) {
        errorFallback = setTimeout(() => {
          errorFallback = undefined;
          onEnd(0);
        }, 25);
      }
    });
    return own;
  };

  connectNow();

  return {
    pause: () => {
      if (closed) return;
      paused = true;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      if (link) {
        clearTimeout(link.answerTimer);
        link.answerTimer = undefined;
      }
      const staleSpare = spare;
      spare = null;
      end(staleSpare);
    },
    check: (awayMs = 0) => {
      if (closed) return;
      paused = false;
      backoffMs = MIN_BACKOFF_MS;
      if (link) {
        // One from before the app was left may have died as well
        const staleSpare = spare;
        spare = null;
        end(staleSpare);
        if (link.isOpen) {
          const probeLimit = awayMs >= AWAY_FAST_PROBE_MS ? RETURN_AWAY_PONG_TIMEOUT_MS : RETURN_PONG_TIMEOUT_MS;
          expectAnswer(link, probeLimit, openSpare);
          ping(link);
        } else {
          // Half-open handshake frozen by OS backgrounding — replace with a fresh socket right away
          const stale = link;
          link = null;
          end(stale);
          connectNow();
        }
      } else {
        clearTimeout(retryTimer);
        retryTimer = undefined;
        connectNow();
      }
    },
    close: () => {
      closed = true;
      clearTimeout(askAgainTimer);
      endAll();
      failPendingCommands(new UnconfirmedError(tr(locale, "remoteProblem.connectionLost")));
    },
  };
}

/** What this phone already has of the desktop's state, so that it need not be sent again. */
export interface HeldRemoteState {
  sessionsRev?: string;
  sessions?: RemoteDesktopSnapshot["sessions"];
  text?: StreamedText | null;
  sentAt?: number;
  /** A part of the threads did not fit on what is here, so all of them are needed. */
  isBehind?: boolean;
}

const describeHeld = ({ sessionsRev = "", text, isBehind }: HeldRemoteState): string => {
  const held = heldOf(text);
  const rev = isBehind || !sessionsRev ? "" : sessionsRev;
  if (!held) return rev;
  // Use "-" placeholder when rev is empty so HTTP header trimming never shifts positional fields left
  return [rev || "-", held.run, held.content, held.reasoning].join(" ");
};

/** State the desktop did not encrypt for this phone is dropped, never shown. */
async function openRemoteState(
  cfg: RemoteDesktopConfig,
  envelope: E2eeEnvelope | null | undefined,
  held: HeldRemoteState,
  isKept = false,
): Promise<RemoteDesktopSnapshot | null> {
  if (!envelope || !cfg.e2eeKey) return null;
  const state = await decryptE2eeJson<RemoteDesktopSnapshot & { _epoch?: string }>(
    envelope,
    cfg.e2eeKey,
    "state",
    { allowStale: true },
  );
  if (!state) return null;
  // After a short break, what the relay kept can be older than what is shown
  if (isKept && (state.sentAt ?? Infinity) < (held.sentAt ?? 0)) return null;
  rememberRun(cfg, state);
  held.sentAt = state.sentAt;
  const { sessionParts: parts } = state;
  const joined = parts && parts.base === held.sessionsRev ? joinSessionParts(held.sessions ?? [], parts) : null;
  const sessions = joined ?? state.sessions;
  if (Array.isArray(sessions)) {
    held.sessions = sessions;
    held.sessionsRev = state.sessionsRev;
    held.isBehind = false;
  } else if (parts) held.isBehind = true;
  const sent = state.streamingOverlay;
  const text = sent && joinText(held.text ?? null, sent);
  // With a part missing, what is shown stays until the whole text comes
  if (text || !sent) held.text = text;
  const shown = held.text;
  return {
    ...state,
    sessions,
    streamingOverlay:
      sent && shown?.msgId === sent.msgId
        ? { msgId: shown.msgId, content: shown.content, reasoning: shown.reasoning }
        : null,
  };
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
  const fresh = await decryptE2eeJson<Record<string, unknown>>(envelope, cfg.e2eeKey, "screen_frame");
  if (fresh) {
    return {
      dataUrl: typeof fresh.dataUrl === "string" ? fresh.dataUrl : "",
      width: typeof fresh.width === "number" ? fresh.width : 0,
      height: typeof fresh.height === "number" ? fresh.height : 0,
      ts: typeof fresh.ts === "number" ? fresh.ts : Date.now(),
      hash: typeof fresh.hash === "string" ? fresh.hash : undefined,
      unchanged: fresh.unchanged === true ? true : undefined,
      error: typeof fresh.error === "string" ? fresh.error : undefined,
      code: typeof fresh.code === "string" ? fresh.code : undefined,
    };
  }
  // If strict replay window rejected it, distinguish control notifications & clock skew from forgery
  const stale = await decryptE2eeJson<Record<string, unknown>>(envelope, cfg.e2eeKey, "screen_frame", {
    allowStale: true,
  });
  if (!stale) return null;
  const code = typeof stale.code === "string" ? stale.code : undefined;
  if (code === "screen_off" || code === "stream_paused") {
    return {
      dataUrl: "",
      width: 0,
      height: 0,
      ts: typeof stale.ts === "number" ? stale.ts : Date.now(),
      error: typeof stale.error === "string" ? stale.error : undefined,
      code,
    };
  }
  return {
    dataUrl: "",
    width: 0,
    height: 0,
    ts: Date.now(),
    code: "clock",
    error: refusalText("clock"),
  };
}

interface CommandAck extends CommandAnswer {
  id: string;
  _epoch?: string;
}

const COMMAND_ACK_TIMEOUT_MS = 10_000;
/** Commands sent through the relay that wait for the desktop's answer, by envelope iv. */
const pendingCommands = new Map<
  string,
  { ws: WebSocket; size: number; tooLarge: string; answered: (result: CommandAnswer) => void; failed: (reason: Error) => void }
>();

/** Sends one command to the paired desktop, always encrypted: through the relay socket, or by HTTP on LAN. */
async function sendRemoteCommand(
  cfg: RemoteDesktopConfig,
  payload: Record<string, unknown> & { type: string },
): Promise<{ ok: boolean; error?: string }> {
  if (!cfg.e2eeKey) {
    throw new Error(tr(locale, "remoteProblem.noKey"));
  }
  let result = await deliverCommand(cfg, cfg.e2eeKey, payload);
  if (result.stale) result = await deliverCommand(cfg, cfg.e2eeKey, payload);
  if (!result.ok) {
    throw new RemoteHttpError(
      400,
      refusalText(result.error === OLD_DESKTOP_REFUSAL ? "unsupported" : result.code) ??
        (result.error
          ? tr(locale, "remoteProblem.refusedBecause", { error: result.error })
          : tr(locale, "remoteProblem.refused")),
      result.code,
    );
  }
  return { ok: true };
}

async function deliverCommand(
  cfg: RemoteDesktopConfig,
  e2eeKey: string,
  payload: Record<string, unknown>,
): Promise<CommandAnswer> {
  // Without a known run the desktop refuses once and names it
  const _epoch = desktopRuns.get(e2eeKey) ?? "";
  const envelope = await encryptE2eeJson({ ...payload, _epoch }, e2eeKey, "command");
  const body = JSON.stringify(envelope);
  if (!isRelayRoomUrl(cfg.url)) {
    const timeoutMs = body.length > 64 * 1024 ? 15_000 : 6000;
    return withRemoteResponse(cfg, "/stoa/v1/command", { method: "POST", body }, timeoutMs, async (res) => {
      if (res.status === 409) {
        const bodyJson = await res.json().catch(() => null);
        if (bodyJson) {
          const ack = await decryptE2eeJson<CommandAck>(bodyJson, e2eeKey, "ack", {
            allowStale: true,
          }).catch(() => null);
          if (ack?.id === envelope.iv) {
            rememberRun(cfg, ack);
            return ack;
          }
        }
        throw toRemoteHttpErrorFromBody(res.status, bodyJson);
      }
      if (!res.ok && res.status !== 400) throw await toRemoteHttpError(res);
      try {
        return (await res.json()) as CommandAnswer;
      } catch (err) {
        // The computer got the command, only its answer broke off
        throw new UnconfirmedError(tr(locale, "remoteProblem.notConfirmed"), { cause: err });
      }
    });
  }
  if (!activeMobileWs || activeMobileWs.readyState !== 1 || activeMobileWsUrl !== cfg.url) {
    throw new Error(tr(locale, "remoteProblem.notConnected"));
  }
  const ws = activeMobileWs;
  const ackTimeoutMs = body.length > 64 * 1024 ? 20_000 : COMMAND_ACK_TIMEOUT_MS;
  return new Promise<CommandAnswer>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCommands.delete(envelope.iv);
      reject(new UnconfirmedError(tr(locale, "remoteProblem.notConfirmed")));
    }, ackTimeoutMs);
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      pendingCommands.delete(envelope.iv);
      finish();
    };
    pendingCommands.set(envelope.iv, {
      ws,
      size: body.length,
      tooLarge: tr(locale, payload.images ? "remoteProblem.imagesTooLarge" : "remoteProblem.tooLong"),
      answered: (res) => settle(() => resolve(res)),
      failed: (reason) => settle(() => reject(reason)),
    });
    try {
      ws.send(body);
    } catch (err) {
      settle(() => reject(new Error(tr(locale, "remoteProblem.notConnected"), { cause: err })));
    }
  });
}

function toRemoteHttpErrorFromBody(status: number, rawBody: unknown): RemoteHttpError {
  const body = rawBody as { error?: { code?: unknown } } | null;
  // Only pictures get that large, and the desktop did not read far enough to say so
  const fallback = status === 413 ? "images_too_large" : "";
  const code = typeof body?.error?.code === "string" ? body.error.code : fallback;
  const isUnknownPhone = !code && (status === 401 || status === 403);
  return new RemoteHttpError(
    status,
    refusalText(code) ?? (isUnknownPhone ? tr(locale, "remoteProblem.pairingEnded") : undefined),
    code,
  );
}

async function toRemoteHttpError(res: Response): Promise<RemoteHttpError> {
  const body = await res.json().catch(() => null);
  return toRemoteHttpErrorFromBody(res.status, body);
}

async function fetchRemoteJson<T>(
  cfg: RemoteDesktopConfig,
  path: string,
  init?: RequestInit,
  timeoutMs = 5000,
): Promise<T> {
  return withRemoteResponse(cfg, path, init, timeoutMs, async (res) => {
    if (!res.ok) throw await toRemoteHttpError(res);
    return (await res.json()) as T;
  });
}

/** Keeps the request timeout & external abort signal active through both headers AND body read. */
async function withRemoteResponse<T>(
  cfg: RemoteDesktopConfig,
  path: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  read: (res: Response) => Promise<T>,
): Promise<T> {
  const { base, key } = splitRemoteUrl(cfg.url);
  const ident = await getMobileClientIdentity();
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const request: RequestInit = {
    ...init,
    redirect: "manual",
    signal: controller.signal,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "X-Stoa-Client-Id": ident.id,
      "X-Stoa-Device-Name": ident.name,
      "X-Stoa-Platform": ident.platform,
      ...(key ? { "X-Relay-Secret": key } : {}),
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  };
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, request);
  } catch (err) {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", onExternalAbort);
    const isCommand = init?.method === "POST";
    const text = tr(locale, isCommand && timedOut ? "remoteProblem.notConfirmed" : "remoteProblem.lanUnreachable");
    // The connection may also have broken after the command was through
    throw isCommand ? new UnconfirmedError(text, { cause: err }) : new Error(text, { cause: err });
  }
  try {
    return await read(res);
  } catch (err) {
    if (err instanceof RemoteHttpError || err instanceof UnconfirmedError) throw err;
    const isCommand = init?.method === "POST";
    const text = tr(locale, isCommand && timedOut ? "remoteProblem.notConfirmed" : "remoteProblem.lanUnreachable");
    throw isCommand ? new UnconfirmedError(text, { cause: err }) : new Error(text, { cause: err });
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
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
  held: HeldRemoteState = {},
  signal?: AbortSignal,
  waitMs = 0,
  retiredEpochs?: ReadonlySet<string>,
): Promise<{
  ok: boolean;
  lanIp: string | null;
  version?: string;
  capabilities?: DesktopHostCapabilities;
  state: RemoteDesktopSnapshot | null;
  rttMs?: number;
}> {
  const t0 = Date.now();
  const effectiveWait = knownVersion && waitMs > 0 ? Math.min(25_000, Math.floor(waitMs)) : 0;
  const path = effectiveWait > 0 ? `/stoa/v1/status?wait=${effectiveWait}` : "/stoa/v1/status";
  const res = await fetchRemoteJson<{
    ok: boolean;
    lanIp: string | null;
    version?: string;
    capabilities?: DesktopHostCapabilities;
    state: E2eeEnvelope | null;
  }>(
    cfg,
    path,
    {
      method: "GET",
      signal,
      headers: { ...(knownVersion ? { "X-Stoa-State": knownVersion } : {}), "X-Stoa-Has": describeHeld(held), "X-Stoa-Reads": "session-parts" },
    },
    effectiveWait > 0 ? effectiveWait + 4000 : 3500,
  );
  // Guard BEFORE mutating `held` so stale/out-of-order LAN responses never roll back incremental delta state
  if (res.state && knownVersion && res.version && !isNewerStateVersion(res.version, knownVersion, retiredEpochs)) {
    return {
      ok: res.ok,
      lanIp: res.lanIp,
      version: knownVersion,
      capabilities: res.capabilities,
      state: null,
      rttMs: effectiveWait > 0 ? undefined : Math.max(1, Date.now() - t0),
    };
  }
  const state = await openRemoteState(cfg, res.state, held);
  return {
    ok: res.ok,
    lanIp: res.lanIp,
    // With a version the computer would answer that nothing changed
    version: held.isBehind ? "" : res.version,
    capabilities: res.capabilities,
    state,
    rttMs: effectiveWait > 0 ? undefined : Math.max(1, Date.now() - t0),
  };
}

/**
 * Why a phone's prompt must not run on the computer, or null. Commands act on the computer's window,
 * models and microphone, except /compact and the skills, which are requests to the model.
 */
export function phoneCommandProblem(text: string, skills: CustomSkill[], locale: Locale): string | null {
  const slash = resolveExactSlashCommand(text, skills);
  if (!slash || slash.id === "compact") return null;
  const { command } = slash;
  if (!slash.skillPrompt) return tr(locale, "remote.commandOnComputer", { command });
  // Alone, a skill only fills in the composer of the computer
  return text.trim().length > command.length ? null : tr(locale, "remote.commandNeedsText", { command });
}

interface UnconfirmedPrompt {
  e2eeKey?: string;
  sessionId?: string;
  text: string;
  images: string[];
  requestId: string;
  /** Messages with the same words that were there before. */
  earlierIds: Set<string>;
}
const MAX_UNCONFIRMED_PROMPTS = 5;
/** Prompts that may have arrived although no answer came. Sent again unchanged, each keeps its id, so that it runs once. */
let unconfirmedPrompts: UnconfirmedPrompt[] = [];

interface ShownPrompt {
  id: string;
  sessionId: string;
  text: string;
}
/** The prompts the computer last showed, by its key. */
let shownPrompts: { e2eeKey?: string; prompts: ShownPrompt[] } = { prompts: [] };

const hasWordsOf = (p: Pick<UnconfirmedPrompt, "sessionId" | "text">, shown: ShownPrompt) =>
  (!p.sessionId || p.sessionId === shown.sessionId) && p.text.trim() === shown.text.trim();

/** Takes what the computer shows as the answer that got lost: from here the same words are a new request. */
export function confirmShownPrompts(e2eeKey: string | undefined, prompts: ShownPrompt[]): void {
  shownPrompts = { e2eeKey, prompts };
  unconfirmedPrompts = unconfirmedPrompts.filter(
    (p) => p.e2eeKey !== e2eeKey || !prompts.some((s) => hasWordsOf(p, s) && !p.earlierIds.has(s.id)),
  );
}

export async function sendRemotePrompt(
  cfg: RemoteDesktopConfig,
  text: string,
  sessionId?: string,
  images?: ImageAttachment[],
  /** Where a new thread works. */
  folder?: string,
): Promise<void> {
  // The computer checks this again with its own skills, which this phone does not know
  const problem = phoneCommandProblem(text, [], locale);
  if (problem) throw new Error(problem);
  const { e2eeKey } = cfg;
  const pictures = (images ?? []).map((i) => i.dataUrl);
  const inThread = (p: UnconfirmedPrompt) => p.e2eeKey === e2eeKey && p.sessionId === sessionId;
  const known = unconfirmedPrompts.find(
    (p) =>
      inThread(p) &&
      p.text === text &&
      p.images.length === pictures.length &&
      p.images.every((url, i) => url === pictures[i]),
  );
  const shown = shownPrompts.e2eeKey === e2eeKey ? shownPrompts.prompts : [];
  const prompt = known ?? {
    e2eeKey,
    sessionId,
    text,
    images: pictures,
    requestId: randomHex(16),
    earlierIds: new Set(shown.filter((s) => hasWordsOf({ sessionId, text }, s)).map((s) => s.id)),
  };
  unconfirmedPrompts = [prompt, ...unconfirmedPrompts.filter((p) => p !== prompt)].slice(0, MAX_UNCONFIRMED_PROMPTS);
  await sendRemoteCommand(cfg, {
    type: "prompt",
    text,
    sessionId,
    requestId: prompt.requestId,
    ...(images && images.length > 0 ? { images } : {}),
    ...(folder ? { folder } : {}),
  });
  // The thread went on, so the same words are a new request from here
  unconfirmedPrompts = unconfirmedPrompts.filter((p) => !inThread(p));
}

export async function sendRemoteApproval(
  cfg: RemoteDesktopConfig,
  approvalId: string,
  decision: "allow-once" | "allow-session" | "deny",
  feedback?: string,
): Promise<void> {
  await sendRemoteCommand(cfg, {
    type: "approval",
    approvalId,
    decision,
    feedback,
    requestId: `appr-${approvalId}`,
  });
}

export async function sendRemoteAnswer(
  cfg: RemoteDesktopConfig,
  questionId: string,
  text: string,
  /** The thread it was typed as a message in. */
  sessionId?: string,
): Promise<void> {
  await sendRemoteCommand(cfg, {
    type: "answer",
    questionId,
    text,
    ...(sessionId ? { sessionId } : {}),
    requestId: `ans-${questionId}`,
  });
}

export async function sendRemoteAbort(cfg: RemoteDesktopConfig, sessionId: string): Promise<void> {
  await sendRemoteCommand(cfg, { type: "abort", sessionId });
}

export async function sendRemoteSteerQueued(
  cfg: RemoteDesktopConfig,
  sessionId: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "steer_queued", sessionId });
}

export async function sendRemoteRemoveQueued(
  cfg: RemoteDesktopConfig,
  id: string,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "remove_queued", id });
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
  /** Only what can be done with it now. An older computer sends all of it. */
  actionsOnly = false,
): Promise<void> {
  await sendRemoteCommand(cfg, { type: "load_work", sessionId, messageId, ...(actionsOnly ? { actionsOnly } : {}) });
}

/** Has the computer do something to its own threads. What came of it is in one of its next states. */
export async function askComputer(
  cfg: RemoteDesktopConfig,
  command: Extract<
    RemoteIncomingCommand,
    {
      type:
        | "list_terminal_sessions"
        | "open_terminal_session"
        | "undo_work"
        | "merge_copy"
        | "discard_copy"
        | "commit_work";
    }
  >,
): Promise<void> {
  const isMutating =
    command.type === "undo_work" ||
    command.type === "merge_copy" ||
    command.type === "discard_copy" ||
    command.type === "commit_work";
  const withId =
    isMutating && !("requestId" in command && command.requestId)
      ? { ...command, requestId: randomHex(16) }
      : command;
  await sendRemoteCommand(cfg, withId);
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

/** Names this phone among those that watch, so that one closing the view does not end it for the others. */
const viewer = async () => ({ viewerId: await ensureMobileClientId() });

/** Screen streaming exists on the relay only; on LAN the phone fetches frames itself. */
export async function sendRemoteScreenControl(
  cfg: RemoteDesktopConfig,
  action: "start" | "stop" | "snapshot",
): Promise<void> {
  if (!isRelayRoomUrl(cfg.url)) return;
  await sendRemoteCommand(cfg, { type: "screen_control", action, ...(await viewer()) });
}

export async function fetchRemoteScreenFrame(
  cfg: RemoteDesktopConfig,
  previousHash?: string,
): Promise<RemoteScreenFrame> {
  const envelope = await fetchRemoteJson<E2eeEnvelope>(
    cfg,
    "/stoa/v1/screen/frame",
    {
      method: "GET",
      headers: previousHash ? { "X-Stoa-Frame-Hash": previousHash } : undefined,
    },
    6000,
  );
  const frame = await openRemoteFrame(cfg, envelope);
  if (!frame && (await decryptE2eeJson(envelope, cfg.e2eeKey ?? "", "screen_frame", { allowStale: true }))) {
    // The key is right, so only the time in the picture is not
    throw new RemoteHttpError(400, refusalText("clock"), "clock");
  }
  if (!frame) throw new Error(tr(locale, "remoteProblem.screenUnreadable"));
  return frame;
}

export async function sendRemoteScreenInput(
  cfg: RemoteDesktopConfig,
  payload: RemoteScreenInputPayload,
): Promise<{ ok: boolean; error?: string }> {
  return sendRemoteCommand(cfg, { type: "screen_input", ...payload, ...(await viewer()) });
}
