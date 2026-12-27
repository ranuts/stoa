import * as fs from "fs/promises";
import process, { type ChildProcess, spawn } from "process";
import { signal } from "nsh";
import { generateE2eeKey } from "./e2ee";
import { randomHex, savedCompanionSecrets } from "./gateway-credentials";
import { detectPlatform, isDesktopPlatform, resolveJsRuntimeBinary } from "./platform";
import type { ArtifactItem, DeliverableFile, MessageWork } from "./types";

export { loadOrCreateCompanionSecrets } from "./gateway-credentials";

export const DEFAULT_GATEWAY_PORT = 11435;
export const DEFAULT_MCP_SERVER_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/mcp`;
export const DEFAULT_RELAY_ORIGIN = "";

let gatewayChild: ChildProcess | null = null;
let activeGatewayToken: string | null = null;
let activeCompanionToken: string | null = null;
let activeE2eeKey: string | null = null;
let activeGatewayLanIp: string | null = null;
let activeGatewayHostName: string | null = null;
let activeRelayOrigin: string | null = null;
let activeRelaySecret: string | null = null;
let activeRelayRoomId: string | null = null;
/** The gateway replaces the code while it runs, so the settings page must follow it. */
const activePairPin = signal<string | null>(null);

export type RelayFailure =
  | "relay_secret"
  | "not_configured"
  | "credentials"
  | "desktop_credential"
  | "room_closed"
  | "not_relay"
  | "interrupted"
  | "unreachable";

export type RelayStatus =
  | { state: "connecting" | "connected" }
  | { state: "failed"; reason: RelayFailure };

/** The desktop's own connection to its relay; null while no relay is in use. */
export const gatewayRelayStatus = signal<RelayStatus | null>(null);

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

export interface RemoteAvailableModel {
  id: string;
  label: string;
  provider: string;
  kind: "local" | "cli" | "cloud";
  active: boolean;
  loaded?: boolean;
}

export interface RemoteProviderHealth {
  id: string;
  label: string;
  kind: "local" | "cli" | "cloud";
  healthy: boolean;
  cooldownSec?: number;
  requestsToday: number;
  lastLatencyMs?: number;
  lastError?: string;
}

export interface RemoteDailyUsage {
  localRequests: number;
  cloudRequests: number;
  localOutputTokens: number;
  cloudOutputTokens: number;
  estimatedLocalSavedUsd: number;
}

export interface RemoteDesktopSnapshot {
  sessionsRev?: number;
  modelName: string;
  autoRoute?: boolean;
  routeTarget?: "local" | "cloud";
  availableModels?: RemoteAvailableModel[];
  providerHealth?: RemoteProviderHealth[];
  dailyUsage?: RemoteDailyUsage;
  workspaceDir: string;
  permissionMode?: "readonly" | "ask" | "auto";
  webSearchEnabled?: boolean;
  enableThinking?: boolean;
  engineRssMb?: number | null;
  contextOccupancyLabel?: string;
  isGenerating: boolean;
  /** The thread that is running, which need not be the one open on the desktop. */
  generatingSessionId?: string | null;
  activeSessionId: string;
  streamingOverlay: { msgId: string; content: string; reasoning: string } | null;
  pendingApproval: {
    /** Names one request: a decision that arrives late must never answer the next one. */
    id: string;
    toolName: string;
    summary: string;
    detail: string;
    riskLevel?: "normal" | "high";
    riskReason?: string;
  } | null;
  pendingQuestion?: { id: string; question: string; options: string[] } | null;
  queued?: Array<{ id: string; sessionId: string; text: string; supplement: boolean }>;
  sessions?: Array<{
    id: string;
    title: string;
    updatedAt?: number;
    /** False while only the title is sent; `load_session` asks for the messages. */
    loaded?: boolean;
    loadFailed?: boolean;
    /** The newest reply ended in an error. */
    failed?: boolean;
    messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      reasoning?: string;
      modelName?: string;
      metrics?: { predTps?: number; wallMs?: number };
      sources?: Array<{ title: string; url: string; snippet?: string }>;
      toolCalls?: Array<{ id: string; name: string; args: string; result?: string }>;
      supplements?: Array<{ id: string; text: string }>;
      deliverables?: DeliverableFile[];
      artifacts?: Array<Omit<ArtifactItem, "content" | "versions">>;
      /** Sent once a phone asked with `load_work`. */
      work?: MessageWork;
      error?: string;
      interrupted?: boolean;
    }>;
  }>;
}

export type RemoteIncomingCommand =
  | { type: "prompt"; sessionId?: string; text: string }
  | {
      type: "approval";
      approvalId: string;
      decision: "allow-once" | "allow-session" | "deny";
      feedback?: string;
    }
  | { type: "answer"; questionId: string; text: string }
  | { type: "abort"; sessionId?: string }
  | { type: "load_session"; sessionId: string }
  | { type: "load_work"; sessionId: string; messageId: string }
  | { type: "select_model"; modelId: string }
  | { type: "set_permission"; mode: "readonly" | "ask" }
  | { type: "set_auto_route"; enabled: boolean }
  | { type: "set_turn_options"; webSearchEnabled?: boolean; enableThinking?: boolean }
  | { type: "add_memory"; id: string; content: string; scope: string; createdAt: number };

export function getGatewayLanIp(): string | null {
  return activeGatewayLanIp;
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
 * phone is dropped and nobody can join again. Never rejects. A relay that is older or out of reach
 * keeps the room, which is then only an empty room that no desktop joins.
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

export function revokeGatewayPeer(clientId: string): void {
  if (!gatewayChild || !clientId) return;
  try {
    gatewayChild.write(`${JSON.stringify({ type: "revoke_peer", clientId })}\n`);
  } catch {
    // ignore if gateway process exited
  }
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
  const host = activeGatewayLanIp || "127.0.0.1";
  return `stoa://pair?url=${encodeURIComponent(`http://${host}:${port}`)}&token=${encodeURIComponent(pairToken)}${nameParam}${e2eeParam}`;
}

export function pushRemoteDesktopState(snapshot: RemoteDesktopSnapshot): void {
  if (!gatewayChild) return;
  try {
    gatewayChild.write(`${JSON.stringify({ type: "state", snapshot })}\n`);
  } catch {
    // ignore if gateway child closed
  }
}

export function pushGatewayRouterConfig(cfg: {
  cloudUpstream?: string;
  cloudApiKey?: string;
  cloudModel?: string;
  autoRoute?: boolean;
  failoverCandidates?: Array<{ baseUrl: string; apiKey: string; model: string; label: string }>;
}): void {
  if (!gatewayChild) return;
  try {
    gatewayChild.write(`${JSON.stringify({ type: "router_config", ...cfg })}\n`);
  } catch {
    // ignore if gateway child closed
  }
}

const generateGatewayToken = () => randomHex(24);

export function getGatewayAuthToken(): string | null {
  return activeGatewayToken;
}

export { EMBEDDED_GATEWAY_SCRIPT } from "./gateway-script";
import { EMBEDDED_GATEWAY_SCRIPT } from "./gateway-script";

export function isGatewayRunning(): boolean {
  return gatewayChild !== null;
}

export function stopLocalGateway(): void {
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
  activeGatewayLanIp = null;
  activeGatewayHostName = null;
  activeRelayOrigin = null;
  activeRelaySecret = null;
  activeRelayRoomId = null;
}

export interface ConnectedMobilePeer {
  id: string;
  name: string;
  platform: string;
  transport: "lan" | "relay";
  ip: string;
  lastSeenAt: number;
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
  stopLocalGateway();

  const port = opts.port ?? DEFAULT_GATEWAY_PORT;
  const nodeBin = await resolveJsRuntimeBinary();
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
  const relayRoomId = relayOrigin
    ? opts.relayRoomId?.trim() || generateGatewayToken().slice(0, 20)
    : "";
  activeGatewayToken = authToken;
  activeCompanionToken = phoneAccess ? companionToken : null;
  activeE2eeKey = e2eeKey;
  activePairPin.set(pairPin || null);
  activeRelayOrigin = relayOrigin || null;
  activeRelaySecret = relaySecret || null;
  activeRelayRoomId = relayRoomId || null;

  const isBunRuntime = /(^|[\\/])bun(\.exe)?$/i.test(nodeBin);
  const evalArgs = isBunRuntime
    ? ["-e", EMBEDDED_GATEWAY_SCRIPT]
    : ["--input-type=module", "-e", EMBEDDED_GATEWAY_SCRIPT];
  const directGranted = new Set([
    "bun",
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
    "/usr/bin/bun",
    "bun.exe",
    "node",
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
  ]);
  const useEnvWrapper = detectPlatform() !== "windows" && !directGranted.has(nodeBin);
  const child = useEnvWrapper
    ? spawn("/usr/bin/env", [nodeBin, ...evalArgs], { lines: true, stdin: "pipe" })
    : spawn(nodeBin, evalArgs, { lines: true, stdin: "pipe" });
  gatewayChild = child;

  const configPayload = JSON.stringify({
    port,
    dataDir: process.dataDir ?? "",
    localUpstream: opts.localUpstream,
    cloudUpstream: opts.cloudUpstream ?? "",
    cloudApiKey: opts.cloudApiKey ?? "",
    cloudModel: opts.cloudModel ?? "gpt-4o-mini",
    authToken,
    companionToken,
    e2eeKey,
    pairPin,
    allowLan: phoneAccess,
    keepAwake: opts.keepAwake ?? true,
    relayOrigin,
    relaySecret,
    relayRoomId,
    desktopSecret: opts.desktopSecret ?? "",
  });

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
        __stoa_pin?: string;
        __stoa_paired?: string;
        __stoa_relay?: "connecting" | "connected" | "failed";
        reason?: string;
        __stoa_remote?:
          | "prompt"
          | "approval"
          | "answer"
          | "abort"
          | "load_session"
          | "load_work"
          | "add_memory"
          | "select_model"
          | "set_permission"
          | "set_auto_route"
          | "set_turn_options";
        sessionId?: string;
        messageId?: string;
        text?: string;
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
      if (ev.__stoa_lan || ev.__stoa_host) {
        if (ev.__stoa_lan) activeGatewayLanIp = ev.__stoa_lan;
        if (ev.__stoa_host) activeGatewayHostName = ev.__stoa_host;
        return;
      }
      if (ev.__stoa_pin) {
        if (gatewayChild === child) activePairPin.set(ev.__stoa_pin);
        return;
      }
      if (ev.__stoa_paired) {
        opts.onPhonePaired?.(ev.__stoa_paired);
        return;
      }
      if (ev.__stoa_relay) {
        if (gatewayChild !== child) return;
        gatewayRelayStatus.set(
          ev.__stoa_relay === "failed"
            ? { state: "failed", reason: isRelayFailure(ev.reason) ? ev.reason : "unreachable" }
            : { state: ev.__stoa_relay },
        );
        return;
      }
      if (Array.isArray(ev.__stoa_peers)) {
        opts.onPeersChange?.(ev.__stoa_peers);
        return;
      }
      if (ev.__stoa_remote === "prompt" && ev.text) {
        opts.onRemoteCommand?.({ type: "prompt", sessionId: ev.sessionId, text: ev.text });
      } else if (ev.__stoa_remote === "approval" && ev.decision && ev.approvalId) {
        opts.onRemoteCommand?.({
          type: "approval",
          approvalId: ev.approvalId,
          decision: ev.decision,
          feedback: ev.feedback,
        });
      } else if (ev.__stoa_remote === "abort") {
        opts.onRemoteCommand?.({ type: "abort", sessionId: ev.sessionId });
      } else if (ev.__stoa_remote === "answer" && ev.questionId && ev.text) {
        opts.onRemoteCommand?.({ type: "answer", questionId: ev.questionId, text: ev.text });
      } else if (ev.__stoa_remote === "load_session" && ev.sessionId) {
        opts.onRemoteCommand?.({ type: "load_session", sessionId: ev.sessionId });
      } else if (ev.__stoa_remote === "load_work" && ev.sessionId && ev.messageId) {
        opts.onRemoteCommand?.({ type: "load_work", sessionId: ev.sessionId, messageId: ev.messageId });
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

  try {
    child.write(`${configPayload}\n`);
  } catch {
    // ignore if child exited immediately
  }

  child.on("exit", () => {
    childExited = true;
    if (gatewayChild === child) {
      gatewayChild = null;
      activeGatewayToken = null;
      activeCompanionToken = null;
      activeE2eeKey = null;
      activePairPin.set(null);
      gatewayRelayStatus.set(null);
      activeGatewayLanIp = null;
      activeGatewayHostName = null;
      activeRelayOrigin = null;
      activeRelaySecret = null;
      activeRelayRoomId = null;
      opts.onExit?.();
    }
  });

  // A newer start may own the global state by now, so a failed one only cleans up its own process
  const stopThisGateway = () => {
    if (gatewayChild === child) stopLocalGateway();
    else if (!childExited) child.kill();
  };
  const healthUrl = `http://127.0.0.1:${port}/health`;
  for (let i = 0; i < 20; i++) {
    if (gatewayError || childExited) {
      stopThisGateway();
      const detail = gatewayError || stderrTail.trim() || "process exited early";
      throw new Error(`Stoa Gateway failed to start on :${port} (${detail})`);
    }
    if (gatewayReady) {
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
        if (res.ok) return `http://127.0.0.1:${port}/v1`;
      } catch {
        // wait for listen
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  stopThisGateway();
  throw new Error(`Stoa Gateway did not respond on :${port}`);
}
