import type { ArtifactItem, CommitDone, DeliverableFile, ImageAttachment, MessageWork } from "../types";
import type { SessionParts } from "./session-parts";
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
  /** The folder or conversation is not one the desktop offered. */
  | "not_offered"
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

/** A conversation held with a command-line program outside Stoa. */
export interface TerminalSession {
  /** The thread it is, or becomes once it is opened. */
  id: string;
  /** The program's name. */
  program: string;
  title: string;
  folder: string;
  updatedAt: number;
}

/** What came of something a phone had the computer do. */
export interface PhoneReport {
  id: string;
  /** The thread or the reply it was asked for. */
  about: string;
  /** Empty when there is nothing to say. */
  text: string;
  /** It says that something did not work. */
  isFailure?: boolean;
}

export interface TerminalSessionList {
  state: "idle" | "loading" | "ready" | "failed";
  list: TerminalSession[];
}

/** The files of a reply that are not committed yet, and where a commit of them would go. */
export interface CommitOffer {
  /** Within the project. */
  files: string[];
  branch: string;
  /** It is the project's main branch, so a pull request needs another one. */
  isMain: boolean;
  canOpenPr: boolean;
  /** Snapshot digest of HEAD + staged index + in-progress git state, verified atomically before commit. */
  indexToken?: string;
}

/** What can be done with the changes of one reply. */
export interface WorkActions {
  /** The files that can be put back as they were. */
  undoable: string[];
  /** The files that were put back; older computers leave it out. */
  undone?: string[];
  offer: CommitOffer | null;
  done: CommitDone | null;
}

/** What a phone shows of the separate copy a thread works in. */
export interface RemoteWorkCopy {
  /** How many files it changed; left out while that is not known. */
  changed?: number;
  conflicts?: string[];
  unmarked?: string[];
  ignored?: string[];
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
  /** Folders a phone may choose for a thread, the one used last first. */
  folders?: string[];
  /** Sent for a while after a phone asked for it. */
  terminalSessions?: TerminalSessionList;
  /** By reply, for those whose work a phone opened. */
  workActions?: Record<string, WorkActions>;
  /** What came of the last things phones had the computer do. */
  reports?: PhoneReport[];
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
  /** In place of `sessions`, for phones that said that they can put it together. */
  sessionParts?: SessionParts;
  /** How many threads of the computer are not among those sent. */
  hiddenThreads?: number;
  sessions?: Array<{
    id: string;
    title: string;
    updatedAt?: number;
    workspaceDir?: string;
    workCopy?: RemoteWorkCopy;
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
  | {
      type: "prompt";
      sessionId?: string;
      text: string;
      images?: ImageAttachment[];
      requestId?: string;
      /** Where a new thread works. */
      folder?: string;
    }
  | {
      type: "approval";
      approvalId: string;
      decision: "allow-once" | "allow-session" | "deny";
      feedback?: string;
      requestId?: string;
    }
  /** With `sessionId` it was typed as a message, and is one for that thread when the question is gone. */
  | { type: "answer"; questionId: string; text: string; sessionId?: string; requestId?: string }
  | { type: "abort"; sessionId?: string }
  | { type: "steer_queued"; sessionId: string }
  | { type: "remove_queued"; id: string }
  | { type: "load_session"; sessionId: string }
  /** `actionsOnly`: what can be done with the changes, without the changes. */
  | { type: "load_work"; sessionId: string; messageId: string; actionsOnly?: boolean }
  | { type: "list_terminal_sessions" }
  | { type: "open_terminal_session"; sessionId: string }
  /** Without a path everything the reply changed. */
  | { type: "undo_work"; sessionId: string; messageId: string; path?: string; requestId?: string }
  | { type: "merge_copy"; sessionId: string; requestId?: string }
  | { type: "discard_copy"; sessionId: string; requestId?: string }
  /** `branch` is the one the user agreed to. */
  | {
      type: "commit_work";
      sessionId: string;
      messageId: string;
      message: string;
      branch: string;
      opensPr: boolean;
      indexToken?: string;
      requestId?: string;
    }
  | { type: "select_model"; modelId: string }
  | { type: "set_permission"; mode: "readonly" | "ask" }
  | { type: "set_auto_route"; enabled: boolean }
  | { type: "set_turn_options"; webSearchEnabled?: boolean; enableThinking?: boolean }
  | { type: "add_memory"; id: string; content: string; scope: string; createdAt: number };
