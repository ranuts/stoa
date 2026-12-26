import * as fs from "fs/promises";
import process, { type ChildProcess, spawn } from "process";
import { generateE2eeKey } from "./e2ee";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";
import { detectPlatform, isDesktopPlatform, resolveJsRuntimeBinary } from "./platform";

const GATEWAY_COMPANION_KEYCHAIN_ACCOUNT = "gateway-companion-token";
const GATEWAY_E2EE_KEYCHAIN_ACCOUNT = "gateway-e2ee-key";
const GATEWAY_ROOM_KEYCHAIN_ACCOUNT = "gateway-relay-room-id";

export const DEFAULT_GATEWAY_PORT = 11435;
export const DEFAULT_GATEWAY_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`;
export const DEFAULT_MCP_SERVER_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/mcp`;
export const DEFAULT_RELAY_ORIGIN = "";

let gatewayChild: ChildProcess | null = null;
let activeGatewayToken: string | null = null;
let activeCompanionToken: string | null = null;
let activeE2eeKey: string | null = null;
let activePairPin: string | null = null;
let activeGatewayLanIp: string | null = null;
let activeGatewayHostName: string | null = null;
let activeRelayOrigin: string | null = null;
let activeRelaySecret: string | null = null;
let activeRelayRoomId: string | null = null;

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
  activeToolLabel?: string;
  mcpServerCount?: number;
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
  queued?: Array<{ sessionId: string; text: string }>;
  sessions?: Array<{
    id: string;
    title: string;
    updatedAt?: number;
    /** False while the desktop has not read this thread from disk; `load_session` asks for it. */
    loaded?: boolean;
    loadFailed?: boolean;
    messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      reasoning?: string;
      modelName?: string;
      metrics?: { predTps?: number; wallMs?: number };
      sources?: Array<{ title: string; url: string; snippet?: string }>;
      toolCalls?: Array<{ id: string; name: string; args: string; result?: string }>;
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
  | { type: "select_model"; modelId: string }
  | { type: "set_permission"; mode: "readonly" | "ask" }
  | { type: "set_auto_route"; enabled: boolean }
  | { type: "set_turn_options"; webSearchEnabled?: boolean; enableThinking?: boolean }
  | { type: "new_session" }
  | { type: "add_memory"; id: string; content: string; scope: string; createdAt: number };

export function getGatewayLanIp(): string | null {
  return activeGatewayLanIp;
}

export function getGatewayPairPin(): string | null {
  return activePairPin;
}

function generatePairPin(): string {
  const bytes = new Uint32Array(1);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return String(100000 + (bytes[0] % 900000));
  }
  return String(100000 + Math.floor(Math.random() * 900000));
}

export async function loadOrCreateCompanionSecrets(forceRotate = false): Promise<{
  companionToken: string;
  e2eeKey: string;
  relayRoomId: string;
  /** False when new credentials could not be stored, so the next launch would load the old ones. */
  saved: boolean;
}> {
  const saves: Array<Promise<boolean>> = [];
  let companionToken = "";
  let e2eeKey = "";
  let relayRoomId = "";
  if (!forceRotate) {
    try {
      const [t, k, r] = await Promise.all([
        loadCloudApiKeySecure(GATEWAY_COMPANION_KEYCHAIN_ACCOUNT),
        loadCloudApiKeySecure(GATEWAY_E2EE_KEYCHAIN_ACCOUNT),
        loadCloudApiKeySecure(GATEWAY_ROOM_KEYCHAIN_ACCOUNT),
      ]);
      if (t.trim().length >= 16) companionToken = t.trim();
      if (k.trim().length >= 32) e2eeKey = k.trim();
      if (/^[a-zA-Z0-9_-]{8,64}$/.test(r.trim())) relayRoomId = r.trim();
    } catch {
      // fall through
    }
  }
  if (!companionToken) {
    companionToken = generateGatewayToken();
    saves.push(saveCloudApiKeySecure(companionToken, GATEWAY_COMPANION_KEYCHAIN_ACCOUNT));
  }
  if (!e2eeKey) {
    e2eeKey = generateE2eeKey();
    saves.push(saveCloudApiKeySecure(e2eeKey, GATEWAY_E2EE_KEYCHAIN_ACCOUNT));
  }
  if (!relayRoomId) {
    relayRoomId = generateGatewayToken().slice(0, 20);
    saves.push(saveCloudApiKeySecure(relayRoomId, GATEWAY_ROOM_KEYCHAIN_ACCOUNT));
  }
  // A missing secret tool may never report back, and the gateway must start regardless
  const saved = await Promise.race([
    Promise.all(saves.map((p) => p.catch(() => false))).then((all) => all.every(Boolean)),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
  ]);
  return { companionToken, e2eeKey, relayRoomId, saved };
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

function generateGatewayToken(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
    throw new Error("Secure CSPRNG (crypto.getRandomValues) is required to generate gateway token");
  }
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getGatewayAuthToken(): string | null {
  return activeGatewayToken;
}

export function getGatewayCompanionToken(): string | null {
  return activeCompanionToken;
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
  activePairPin = null;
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
  /** Lets paired phones connect over LAN and the relay. Off: only this computer can reach the gateway. */
  phoneAccess?: boolean;
  relayOrigin?: string;
  keepAwake?: boolean;
  onRemoteCommand?: (cmd: RemoteIncomingCommand) => void;
  onPeersChange?: (peers: ConnectedMobilePeer[]) => void;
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
  let relayOrigin = "";
  let relaySecret = "";
  if (rawRelay) {
    try {
      const parsed = new URL(rawRelay);
      relaySecret = (parsed.searchParams.get("key") ?? "").trim();
      parsed.search = "";
      relayOrigin = parsed.toString();
      while (relayOrigin.endsWith("/")) relayOrigin = relayOrigin.slice(0, -1);
    } catch {
      relayOrigin = rawRelay;
      while (relayOrigin.endsWith("/")) relayOrigin = relayOrigin.slice(0, -1);
    }
  }
  const relayRoomId = relayOrigin
    ? opts.relayRoomId?.trim() || generateGatewayToken().slice(0, 20)
    : "";
  activeGatewayToken = authToken;
  activeCompanionToken = phoneAccess ? companionToken : null;
  activeE2eeKey = e2eeKey;
  activePairPin = pairPin || null;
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
        __stoa_remote?:
          | "prompt"
          | "approval"
          | "answer"
          | "abort"
          | "load_session"
          | "add_memory"
          | "select_model"
          | "set_permission"
          | "set_auto_route"
          | "set_turn_options"
          | "new_session";
        sessionId?: string;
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
      } else if (ev.__stoa_remote === "new_session") {
        opts.onRemoteCommand?.({ type: "new_session" });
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
      activePairPin = null;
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
