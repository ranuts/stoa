import type { ArtifactItem, DeliverableFile, ImageAttachment, MessageWork } from "../types";
import type { StreamedText } from "./streamed-text";

/**
 * Shared protocol contract between Stoa Desktop, Local Gateway (`apps/gateway`),
 * and Mobile Companion clients. Pure types, zero `nsh` or `node:*` coupling.
 */

export interface DesktopHostCapabilities {
  screenCapture: boolean;
  inputControl: boolean;
  primaryMod: "cmd" | "ctrl";
  platform: string;
}

/** The first line on stdin. Secrets go this way because process arguments are visible to every program. */
export interface GatewayConfig {
  port: number;
  dataDir: string;
  localUpstream: string;
  cloudUpstream: string;
  cloudApiKey: string;
  cloudModel: string;
  authToken: string;
  companionToken: string;
  e2eeKey: string;
  pairPin: string;
  allowLan: boolean;
  keepAwake: boolean;
  relayOrigin: string;
  relaySecret: string;
  relayRoomId: string;
  desktopSecret: string;
  /** Whether phones may see this screen and click or type on it. */
  phoneScreenControl: boolean;
  /** Optional macOS Screen Sharing (127.0.0.1:5900 RFB) credentials for lock-screen capture & unlock. */
  rfbUsername?: string;
  rfbPassword?: string;
  /** For tests: how often the relay gets the state while no phone is connected to it. */
  unwatchedStateMs?: number;
}

export interface RouterConfig {
  cloudUpstream?: string;
  cloudApiKey?: string;
  cloudModel?: string;
  autoRoute?: boolean;
  failoverCandidates?: Array<{ baseUrl: string; apiKey: string; model: string; label: string }>;
}

/** Every later line on stdin. */
export type GatewayMessage =
  | { type: "state"; snapshot: RemoteDesktopSnapshot }
  | ({ type: "router_config" } & RouterConfig)
  | { type: "screen_access"; enabled: boolean }
  | { type: "rfb_credentials"; username: string; password: string }
  | { type: "revoke_peer"; clientId: string };

/** Why the desktop refused a phone's command, where the phone has something to say about it. */
export type CommandRefusal =
  | "clock"
  | "screen_off"
  | "read_only"
  /** Not known to be unlocked, so typed text could end up anywhere. */
  | "locked"
  | "too_long"
  | "too_many_images"
  | "images_too_large"
  | "image_type"
  | "model_gone"
  | "permission_locked"
  /** A newer phone app asks for something this desktop does not know. */
  | "unsupported";

/** The desktop's answer to a phone's command, the same through the relay and on Wi-Fi. */
export interface CommandAnswer {
  ok: boolean;
  error?: string;
  code?: CommandRefusal;
  /** Meant for an earlier run of the gateway. The phone sends it again with the current run's name. */
  stale?: boolean;
}

export type RelayFailure =
  | "relay_secret"
  | "not_configured"
  | "credentials"
  | "desktop_credential"
  | "room_closed"
  | "not_relay"
  | "interrupted"
  | "unreachable";

export interface ConnectedMobilePeer {
  id: string;
  name: string;
  platform: string;
  transport: "lan" | "relay";
  ip: string;
  lastSeenAt: number;
}

export interface RemoteAvailableModel {
  id: string;
  label: string;
  provider: string;
  kind: "local" | "cli" | "cloud";
  active: boolean;
  loaded?: boolean;
  /** Superseded by a newer one: shown only on request. */
  older?: boolean;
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
  /** Names one version of `sessions` across restarts of the desktop. */
  sessionsRev: string;
  /** The computer's clock when this was sent, which may differ from the phone's. */
  sentAt?: number;
  modelName: string;
  autoRoute?: boolean;
  routeTarget?: "local" | "cloud";
  availableModels?: RemoteAvailableModel[];
  providerHealth?: RemoteProviderHealth[];
  dailyUsage?: RemoteDailyUsage;
  hostCapabilities?: DesktopHostCapabilities;
  workspaceDir: string;
  /** Stoa's own, for API and local models. */
  permissionMode?: "readonly" | "ask" | "auto";
  /** Read-only was set at the computer, so a phone cannot lift it. */
  permissionLocked?: boolean;
  /** Set while a CLI answers: its name and the mode it runs in, empty when it has not told. */
  cliPermission?: { name: string; mode: string };
  webSearchEnabled?: boolean;
  enableThinking?: boolean;
  engineRssMb?: number | null;
  contextOccupancyLabel?: string;
  isGenerating: boolean;
  /** The thread that is running, which need not be the one open on the desktop. */
  generatingSessionId?: string | null;
  activeSessionId: string;
  /** Every thread that is running; `generatingSessionId` is the one `streamingOverlay` belongs to. */
  runningIds?: string[];
  /** Threads that wait for the user. Of their requests only one is sent. */
  waitingIds?: string[];
  streamingOverlay: StreamedText | null;
  pendingApproval: {
    /** Names one request: a decision that arrives late must never answer the next one. */
    id: string;
    sessionId?: string;
    toolName: string;
    summary: string;
    detail: string;
    riskLevel?: "normal" | "high";
    riskReason?: string;
    /** `detail` was cut to fit. */
    shortened?: boolean;
  } | null;
  pendingQuestion?: { id: string; sessionId?: string; question: string; options: string[] } | null;
  queued?: Array<{ id: string; sessionId: string; text: string; supplement: boolean }>;
  sessions?: Array<{
    id: string;
    title: string;
    updatedAt?: number;
    /** False while only the title is sent; `load_session` asks for the messages. */
    loaded?: boolean;
    loadFailed?: boolean;
    /** Older messages that were not sent. */
    omitted?: number;
    /** Cut to make room for other threads: `load_session` may bring more. */
    partial?: boolean;
    /** The newest reply ended in an error. */
    failed?: boolean;
    messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      images?: ImageAttachment[];
      reasoning?: string;
      modelName?: string;
      metrics?: { predTps?: number; wallMs?: number; turnMs?: number };
      startedAt?: number;
      sources?: Array<{ title: string; url: string; snippet?: string }>;
      toolCalls?: Array<{ id: string; name: string; args: string; result?: string; status?: "running" | "done" | "error" }>;
      supplements?: Array<{ id: string; text: string }>;
      deliverables?: DeliverableFile[];
      artifacts?: Array<Omit<ArtifactItem, "content" | "versions">>;
      /** Sent once a phone asked with `load_work`. */
      work?: MessageWork;
      error?: string;
      interrupted?: boolean;
      truncated?: boolean;
      filesElsewhere?: "discarded" | "original";
      /** Too long to send whole: part of the text or of the steps is missing. */
      shortened?: boolean;
    }>;
  }>;
}

export type RemoteIncomingCommand =
  | { type: "prompt"; sessionId?: string; text: string; images?: ImageAttachment[]; requestId?: string }
  | {
      type: "approval";
      approvalId: string;
      decision: "allow-once" | "allow-session" | "deny";
      feedback?: string;
    }
  | { type: "answer"; questionId: string; text: string }
  | { type: "abort"; sessionId?: string }
  | { type: "steer_queued"; sessionId: string }
  | { type: "remove_queued"; id: string }
  | { type: "load_session"; sessionId: string }
  | { type: "load_work"; sessionId: string; messageId: string }
  | { type: "select_model"; modelId: string }
  | { type: "set_permission"; mode: "readonly" | "ask" }
  | { type: "set_auto_route"; enabled: boolean }
  | { type: "set_turn_options"; webSearchEnabled?: boolean; enableThinking?: boolean }
  | { type: "add_memory"; id: string; content: string; scope: string; createdAt: number };
