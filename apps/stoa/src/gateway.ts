import { DEFAULT_CLOUD, detectCloudProvider } from "./inference/cloud-presets";
import * as fs from "fs/promises";
import process, { type ChildProcess, spawn } from "process";
import { signal } from "nsh";
import { generateE2eeKey } from "./e2ee";
import { randomHex, savedCompanionSecrets } from "./gateway-credentials";
import { isDesktopPlatform, spawnJsRuntime } from "./platform";
import { recordProviderFailure, recordProviderSuccess } from "./inference/provider-pool";
import type { ImageAttachment } from "./types";
import type {
  ConnectedMobilePeer,
  GatewayConfig,
  GatewayMessage,
  RelayFailure,
  RemoteDesktopSnapshot,
  RemoteIncomingCommand,
  RouterConfig,
} from "./gateway-protocol";

export { loadOrCreateCompanionSecrets } from "./gateway-credentials";
export type {
  ConnectedMobilePeer,
  RelayFailure,
  RemoteAvailableModel,
  RemoteDailyUsage,
  RemoteDesktopSnapshot,
  RemoteIncomingCommand,
  RemoteProviderHealth,
} from "./gateway-protocol";

export const DEFAULT_GATEWAY_PORT = 11435;
export const DEFAULT_RELAY_ORIGIN = "";

let gatewayChild: ChildProcess | null = null;
let gatewayGen = 0;
let activeGatewayToken: string | null = null;
let activeCompanionToken: string | null = null;
let activeE2eeKey: string | null = null;
/** Changes when this computer joins another Wi-Fi, so the QR code and the address shown must follow it. */
const activeGatewayLanIp = signal<string | null>(null);
let activeGatewayHostName: string | null = null;
let activeRelayOrigin: string | null = null;
let activeRelaySecret: string | null = null;
let activeRelayRoomId: string | null = null;
/** The gateway replaces the code while it runs, so the settings page must follow it. */
const activePairPin = signal<string | null>(null);

export type RelayStatus =
  | { state: "connecting" | "connected" }
  | { state: "failed"; reason: RelayFailure };

/** The desktop's own connection to its relay; null while no relay is in use. */
export const gatewayRelayStatus = signal<RelayStatus | null>(null);

/** What relay/src/index.ts takes from a desktop in one message, in characters. */
const RELAY_MESSAGE_CHARS = 2 * 1024 * 1024;
const MIN_RELAY_MESSAGE = 256 * 1024;
/** The longest encrypted state to send; lower once a relay refused one as too large. */
export const relayMessageLimit = signal(RELAY_MESSAGE_CHARS);

const RELAY_FAILURES: readonly string[] = [
  "relay_secret",
  "not_configured",
  "credentials",
  "desktop_credential",
  "room_closed",
  "not_relay",
  "interrupted",
  "unreachable",
] satisfies RelayFailure[];
const isRelayFailure = (v: string | undefined): v is RelayFailure =>
  v !== undefined && RELAY_FAILURES.includes(v);

export function getGatewayLanIp(): string | null {
  return activeGatewayLanIp();
}

export function getGatewayPairPin(): string | null {
  return activePairPin();
}

function generatePairPin(): string {
  const bytes = new Uint32Array(1);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return String(100000 + (bytes[0] % 900000));
  }
  return String(100000 + Math.floor(Math.random() * 900000));
}

function parseRelayUrl(raw: string): { origin: string; secret: string } {
  const trimmed = raw.trim();
  let origin = trimmed;
  let secret = "";
  try {
    const parsed = new URL(trimmed);
    secret = (parsed.searchParams.get("key") ?? "").trim();
    parsed.search = "";
    origin = parsed.toString();
  } catch {
    // used as typed
  }
  while (origin.endsWith("/")) origin = origin.slice(0, -1);
  return { origin, secret };
}

/**
 * Asks the relay to close this desktop's room for good, before its credentials are replaced: every
 * phone is dropped and nobody can join again. Never rejects. A relay that is out of reach keeps the
 * room, which is then only an empty room that no desktop joins.
 */
export async function retireRelayRoom(
  relayUrl: string,
  timeoutMs = 3000,
): Promise<"closed" | "unsupported" | "unreachable" | "none"> {
  const { origin, secret } = parseRelayUrl(relayUrl);
  if (!origin) return "none";
  try {
    const saved = await savedCompanionSecrets();
    if (!saved) return "none";
    const res = await fetch(`${origin}/room/${saved.relayRoomId}/stoa/v1/room/close`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${saved.companionToken}`,
        "X-Stoa-Desktop": saved.desktopSecret,
        ...(secret ? { "X-Relay-Secret": secret } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // 410: closed before
    return res.ok || res.status === 410 ? "closed" : "unsupported";
  } catch {
    return "unreachable";
  }
}

function tellGateway(msg: GatewayMessage): void {
  try {
    gatewayChild?.write(`${JSON.stringify(msg)}\n`);
  } catch {
    // The process just exited
  }
}

export function revokeGatewayPeer(clientId: string): void {
  if (clientId) tellGateway({ type: "revoke_peer", clientId });
}

export function getMobilePairingLink(port = DEFAULT_GATEWAY_PORT): string | null {
  const pairToken = activeCompanionToken;
  if (!pairToken) return null;
  const nameParam = activeGatewayHostName ? `&name=${encodeURIComponent(activeGatewayHostName)}` : "";
  const e2eeParam = activeE2eeKey ? `&e2ee=${encodeURIComponent(activeE2eeKey)}` : "";
  if (activeRelayOrigin && activeRelayRoomId) {
    const keySuffix = activeRelaySecret ? `?key=${encodeURIComponent(activeRelaySecret)}` : "";
    const relayUrl = `${activeRelayOrigin}/room/${activeRelayRoomId}${keySuffix}`;
    return `stoa://pair?url=${encodeURIComponent(relayUrl)}&token=${encodeURIComponent(pairToken)}${nameParam}${e2eeParam}`;
  }
  const host = activeGatewayLanIp() || "127.0.0.1";
  return `stoa://pair?url=${encodeURIComponent(`http://${host}:${port}`)}&token=${encodeURIComponent(pairToken)}${nameParam}${e2eeParam}`;
}

export function pushRemoteDesktopState(snapshot: RemoteDesktopSnapshot): void {
  tellGateway({ type: "state", snapshot });
}

/** Turning it off also ends a running stream. */
export function pushScreenAccess(enabled: boolean): void {
  tellGateway({ type: "screen_access", enabled });
}

export function pushRfbCredentials(username: string, password: string): void {
  tellGateway({ type: "rfb_credentials", username, password });
}

export function pushGatewayRouterConfig(cfg: RouterConfig): void {
  tellGateway({ type: "router_config", ...cfg });
}

export const generateGatewayToken = () => randomHex(24);

export function getGatewayAuthToken(): string | null {
  return activeGatewayToken;
}

export function isGatewayRunning(): boolean {
  return gatewayChild !== null;
}

export function stopLocalGateway(): void {
  gatewayGen++;
  if (gatewayChild) {
    try {
      gatewayChild.kill();
    } catch {
      // ignore
    }
    gatewayChild = null;
  }
  activeGatewayToken = null;
  activeCompanionToken = null;
  activeE2eeKey = null;
  activePairPin.set(null);
  gatewayRelayStatus.set(null);
  relayMessageLimit.set(RELAY_MESSAGE_CHARS);
  activeGatewayLanIp.set(null);
  activeGatewayHostName = null;
  activeRelayOrigin = null;
  activeRelaySecret = null;
  activeRelayRoomId = null;
}

export async function stopLocalGatewayAndWait(timeoutMs = 2000): Promise<void> {
  const prev = gatewayChild;
  if (!prev) {
    stopLocalGateway();
    return;
  }
  // Attach exit listener BEFORE calling kill() so an immediate process exit is never missed
  const exited = new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    try {
      prev.on("exit", finish);
    } catch {
      finish();
    }
  });
  stopLocalGateway();
  await exited;
}

export interface GatewayOptions {
  port?: number;
  localUpstream: string;
  cloudUpstream?: string;
  cloudApiKey?: string;
  cloudModel?: string;
  authToken?: string;
  companionToken?: string;
  e2eeKey?: string;
  relayRoomId?: string;
  desktopSecret?: string;
  /** Lets paired phones connect over LAN and the relay. Off: only this computer can reach the gateway. */
  phoneAccess?: boolean;
  /** Whether paired phones may see this screen and click or type on it. */
  phoneScreenControl?: boolean;
  /** Optional macOS Screen Sharing (127.0.0.1:5900 RFB) credentials for lock-screen unlock. */
  rfbUsername?: string;
  rfbPassword?: string;
  relayOrigin?: string;
  keepAwake?: boolean;
  onRemoteCommand?: (cmd: RemoteIncomingCommand) => void;
  onPeersChange?: (peers: ConnectedMobilePeer[]) => void;
  /** A phone was just paired with the 6-digit code. */
  onPhonePaired?: (deviceName: string) => void;
  onExit?: () => void;
}

/**
 * Starts the local OpenAI-compatible AI Gateway (default :11435) so Cursor,
 * VS Code, Zed, or Claude Code can share Stoa's local/cloud routing.
 */
export async function startLocalGateway(opts: GatewayOptions): Promise<string> {
  if (!isDesktopPlatform()) {
    throw new Error("Local AI Gateway is only available on desktop.");
  }
  await stopLocalGatewayAndWait();
  const myGen = ++gatewayGen;

  const port = opts.port ?? DEFAULT_GATEWAY_PORT;
  const authToken = opts.authToken?.trim() || generateGatewayToken();
  const companionToken =
    opts.companionToken?.trim() || (opts.authToken?.trim() ? authToken : generateGatewayToken());
  const e2eeKey = opts.e2eeKey?.trim() || generateE2eeKey();
  const phoneAccess = opts.phoneAccess ?? false;
  const pairPin = phoneAccess ? generatePairPin() : "";
  const rawRelay = phoneAccess
    ? (opts.relayOrigin ?? process.env.STOA_RELAY_URL ?? DEFAULT_RELAY_ORIGIN).trim()
    : "";
  const { origin: relayOrigin, secret: relaySecret } = parseRelayUrl(rawRelay);
  const desktopSecret = opts.desktopSecret ?? "";
  // The room is named after the secret, so one is worth nothing without the other
  const relayRoomId = relayOrigin && desktopSecret ? (opts.relayRoomId ?? "") : "";

  const { EMBEDDED_GATEWAY_SCRIPT } = await import("./gateway-script");
  const child = await spawnJsRuntime(EMBEDDED_GATEWAY_SCRIPT);
  if (myGen !== gatewayGen) {
    try {
      child.kill();
    } catch {
      // ignore
    }
    throw new Error("Stoa Gateway start superseded");
  }
  activeGatewayToken = authToken;
  activeCompanionToken = phoneAccess ? companionToken : null;
  activeE2eeKey = e2eeKey;
  activePairPin.set(pairPin || null);
  activeRelayOrigin = relayOrigin || null;
  activeRelaySecret = relaySecret || null;
  activeRelayRoomId = relayRoomId || null;
  gatewayChild = child;

  const config: GatewayConfig = {
    port,
    dataDir: process.dataDir ?? "",
    localUpstream: opts.localUpstream,
    cloudUpstream: opts.cloudUpstream ?? "",
    cloudApiKey: opts.cloudApiKey ?? "",
    cloudModel: opts.cloudModel ?? DEFAULT_CLOUD.model,
    authToken,
    companionToken: phoneAccess ? companionToken : "",
    e2eeKey,
    pairPin,
    allowLan: phoneAccess,
    keepAwake: opts.keepAwake ?? true,
    relayOrigin,
    relaySecret,
    relayRoomId,
    desktopSecret,
    phoneScreenControl: opts.phoneScreenControl ?? false,
    ...(opts.rfbPassword ? { rfbUsername: opts.rfbUsername ?? "", rfbPassword: opts.rfbPassword } : {}),
  };

  let gatewayReady = false;
  let gatewayError = "";
  let childExited = false;
  let stderrTail = "";

  child.on("stderr", (line) => {
    if (stderrTail.length < 2048) {
      stderrTail += `${line}\n`;
    }
  });

  child.on("stdout", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const ev = JSON.parse(trimmed) as {
        __stoa_ready?: boolean;
        __stoa_error?: string;
        __stoa_lan?: string;
        __stoa_host?: string;
        __stoa_peers?: ConnectedMobilePeer[];
        __stoa_metric?: {
          baseUrl?: string;
          route?: string;
          ok?: boolean;
          status?: number;
          latencyMs?: number;
          error?: string;
        };
        __stoa_pin?: string;
        __stoa_paired?: string;
        __stoa_too_large?: number;
        __stoa_relay?: "connecting" | "connected" | "failed";
        reason?: string;
        requestId?: string;
        __stoa_remote?:
          | "prompt"
          | "approval"
          | "answer"
          | "abort"
          | "steer_queued"
          | "remove_queued"
          | "load_session"
          | "load_work"
          | "list_terminal_sessions"
          | "open_terminal_session"
          | "undo_work"
          | "merge_copy"
          | "discard_copy"
          | "commit_work"
          | "add_memory"
          | "select_model"
          | "set_permission"
          | "set_auto_route"
          | "set_turn_options";
        sessionId?: string;
        messageId?: string;
        actionsOnly?: boolean;
        text?: string;
        images?: ImageAttachment[];
        folder?: string;
        path?: string;
        branch?: string;
        opensPr?: boolean;
        indexToken?: string;
        modelId?: string;
        mode?: "readonly" | "ask";
        enabled?: boolean;
        webSearchEnabled?: boolean;
        enableThinking?: boolean;
        decision?: "allow-once" | "allow-session" | "deny";
        approvalId?: string;
        questionId?: string;
        feedback?: string;
        id?: string;
        content?: string;
        scope?: string;
        createdAt?: number;
      };
      if (ev.__stoa_ready) {
        gatewayReady = true;
        return;
      }
      if (ev.__stoa_error) {
        gatewayError = ev.__stoa_error;
        return;
      }
      if (gatewayChild !== child) return;
      if (ev.__stoa_lan !== undefined) {
        // The name first: only the address makes the QR code follow
        activeGatewayHostName = ev.__stoa_host || null;
        activeGatewayLanIp.set(ev.__stoa_lan || null);
        return;
      }
      if (ev.__stoa_pin) {
        activePairPin.set(ev.__stoa_pin);
        return;
      }
      if (ev.__stoa_paired) {
        opts.onPhonePaired?.(ev.__stoa_paired);
        return;
      }
      if (ev.__stoa_relay) {
        gatewayRelayStatus.set(
          ev.__stoa_relay === "failed"
            ? { state: "failed", reason: isRelayFailure(ev.reason) ? ev.reason : "unreachable" }
            : { state: ev.__stoa_relay },
        );
        return;
      }
      if (ev.__stoa_too_large) {
        const accepted = ev.__stoa_too_large;
        // Refused although it should have fitted: aim lower
        relayMessageLimit.update((aimed) => Math.max(MIN_RELAY_MESSAGE, Math.min(accepted, aimed / 2)));
        return;
      }
      if (Array.isArray(ev.__stoa_peers)) {
        opts.onPeersChange?.(ev.__stoa_peers);
        return;
      }
      if (ev.__stoa_metric) {
        const m = ev.__stoa_metric;
        const provId =
          m.route === "local"
            ? "local"
            : (detectCloudProvider(m.baseUrl ?? "")?.id ?? "custom");
        if (m.ok) {
          recordProviderSuccess(provId, { wallMs: m.latencyMs });
        } else {
          recordProviderFailure(provId, m.error || `HTTP ${m.status ?? 502}`);
        }
        return;
      }
      const promptImages = Array.isArray(ev.images) && ev.images.length > 0 ? ev.images : undefined;
      if (ev.__stoa_remote === "prompt" && (ev.text || promptImages)) {
        opts.onRemoteCommand?.({
          type: "prompt",
          sessionId: ev.sessionId,
          text: ev.text ?? "",
          ...(promptImages ? { images: promptImages } : {}),
          ...(ev.requestId ? { requestId: ev.requestId } : {}),
          ...(ev.folder ? { folder: ev.folder } : {}),
        });
      } else if (ev.__stoa_remote === "approval" && ev.decision && ev.approvalId) {
        opts.onRemoteCommand?.({
          type: "approval",
          approvalId: ev.approvalId,
          decision: ev.decision,
          feedback: ev.feedback,
          ...(ev.requestId ? { requestId: ev.requestId } : {}),
        });
      } else if (ev.__stoa_remote === "abort") {
        opts.onRemoteCommand?.({ type: "abort", sessionId: ev.sessionId });
      } else if (ev.__stoa_remote === "steer_queued" && ev.sessionId) {
        opts.onRemoteCommand?.({ type: "steer_queued", sessionId: ev.sessionId });
      } else if (ev.__stoa_remote === "remove_queued" && ev.id) {
        opts.onRemoteCommand?.({ type: "remove_queued", id: ev.id });
      } else if (ev.__stoa_remote === "answer" && ev.questionId && ev.text) {
        opts.onRemoteCommand?.({
          type: "answer",
          questionId: ev.questionId,
          text: ev.text,
          ...(ev.sessionId ? { sessionId: ev.sessionId } : {}),
          ...(ev.requestId ? { requestId: ev.requestId } : {}),
        });
      } else if (ev.__stoa_remote === "load_session" && ev.sessionId) {
        opts.onRemoteCommand?.({ type: "load_session", sessionId: ev.sessionId });
      } else if (ev.__stoa_remote === "load_work" && ev.sessionId && ev.messageId) {
        opts.onRemoteCommand?.({
          type: "load_work",
          sessionId: ev.sessionId,
          messageId: ev.messageId,
          ...(typeof ev.actionsOnly === "boolean" ? { actionsOnly: ev.actionsOnly } : {}),
        });
      } else if (ev.__stoa_remote === "list_terminal_sessions") {
        opts.onRemoteCommand?.({ type: "list_terminal_sessions" });
      } else if (ev.__stoa_remote === "open_terminal_session" && ev.sessionId) {
        opts.onRemoteCommand?.({ type: "open_terminal_session", sessionId: ev.sessionId });
      } else if ((ev.__stoa_remote === "merge_copy" || ev.__stoa_remote === "discard_copy") && ev.sessionId) {
        opts.onRemoteCommand?.({
          type: ev.__stoa_remote,
          sessionId: ev.sessionId,
          ...(ev.requestId ? { requestId: ev.requestId } : {}),
        });
      } else if (ev.__stoa_remote === "undo_work" && ev.sessionId && ev.messageId) {
        opts.onRemoteCommand?.({
          type: "undo_work",
          sessionId: ev.sessionId,
          messageId: ev.messageId,
          ...(ev.path ? { path: ev.path } : {}),
          ...(ev.requestId ? { requestId: ev.requestId } : {}),
        });
      } else if (ev.__stoa_remote === "commit_work" && ev.sessionId && ev.messageId && ev.text && ev.branch) {
        opts.onRemoteCommand?.({
          type: "commit_work",
          sessionId: ev.sessionId,
          messageId: ev.messageId,
          message: ev.text,
          branch: ev.branch,
          opensPr: ev.opensPr === true,
          ...(ev.indexToken ? { indexToken: ev.indexToken } : {}),
          ...(ev.requestId ? { requestId: ev.requestId } : {}),
        });
      } else if (ev.__stoa_remote === "select_model" && ev.modelId) {
        opts.onRemoteCommand?.({ type: "select_model", modelId: ev.modelId });
      } else if (
        ev.__stoa_remote === "set_permission" &&
        (ev.mode === "readonly" || ev.mode === "ask")
      ) {
        opts.onRemoteCommand?.({ type: "set_permission", mode: ev.mode });
      } else if (ev.__stoa_remote === "set_auto_route" && typeof ev.enabled === "boolean") {
        opts.onRemoteCommand?.({ type: "set_auto_route", enabled: ev.enabled });
      } else if (ev.__stoa_remote === "set_turn_options") {
        opts.onRemoteCommand?.({
          type: "set_turn_options",
          ...(typeof ev.webSearchEnabled === "boolean"
            ? { webSearchEnabled: ev.webSearchEnabled }
            : {}),
          ...(typeof ev.enableThinking === "boolean"
            ? { enableThinking: ev.enableThinking }
            : {}),
        });
      } else if (ev.__stoa_remote === "add_memory" && ev.content) {
        opts.onRemoteCommand?.({
          type: "add_memory",
          id: ev.id || `mem-${Date.now().toString(36)}`,
          content: ev.content,
          scope: ev.scope || "global",
          createdAt: typeof ev.createdAt === "number" ? ev.createdAt : Date.now(),
        });
      }
    } catch {
      // ignore non-JSON stdout
    }
  });

  child.on("exit", () => {
    childExited = true;
    if (gatewayChild === child) {
      gatewayChild = null;
      activeGatewayToken = null;
      activeCompanionToken = null;
      activeE2eeKey = null;
      activePairPin.set(null);
      gatewayRelayStatus.set(null);
      relayMessageLimit.set(RELAY_MESSAGE_CHARS);
      activeGatewayLanIp.set(null);
      activeGatewayHostName = null;
      activeRelayOrigin = null;
      activeRelaySecret = null;
      activeRelayRoomId = null;
      opts.onExit?.();
    }
  });

  try {
    child.write(`${JSON.stringify(config)}\n`);
  } catch {
    // ignore if child exited immediately
  }

  // A newer start may own the global state by now, so a failed one only cleans up its own process
  const stopThisGateway = () => {
    if (gatewayChild === child) stopLocalGateway();
    else if (!childExited) child.kill();
  };
  const healthUrl = `http://127.0.0.1:${port}/health`;
  for (let i = 0; i < 40; i++) {
    if (gatewayError || childExited) {
      stopThisGateway();
      const detail = gatewayError || stderrTail.trim() || "process exited early";
      throw new Error(`Stoa Gateway failed to start on :${port} (${detail})`);
    }
    if (gatewayReady) {
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
        if (gatewayChild !== child || childExited) {
          stopThisGateway();
          throw new Error(`Stoa Gateway was stopped during startup on :${port}`);
        }
        if (res.ok) return `http://127.0.0.1:${port}/v1`;
      } catch (err) {
        if (gatewayChild !== child || childExited) throw err;
        // wait for listen
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  stopThisGateway();
  throw new Error(`Stoa Gateway did not respond on :${port}`);
}
