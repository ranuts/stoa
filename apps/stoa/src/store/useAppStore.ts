import type { OpenWork } from "../remote-sessions";
import { batch, computed, signal, untracked } from "nsh";
import { DEFAULT_CUSTOM_SKILLS, type CustomSkill } from "../commands";
import type { PendingApprovalState } from "../harness/approvals";
import type { PendingAskUserState } from "../harness/approvals";
import type { PendingWebSetupState } from "../components/WebSetupModal";
import type { SettingsTab } from "../components/EngineDrawer";
import type { StreamingOverlay } from "../components/MessageList";
import type { RightDockTab } from "../components/WorkspacePanel";
import { cliOwnModes, cliPermissionState, cliRefusedModels, detectedCliAgents, parseCliBaseUrl, providerModelName } from "../cli-backend";
import { DEFAULT_CLOUD, detectCloudProvider } from "../inference/cloud-presets";
import { cleanModelDisplayName } from "../desktop-bridge";
import type { DiscoveredGguf, DownloadProgress, LocalModelPaths, SpecMode } from "../inference/engine";
import { buildHardwareProfile, type ContextMode, type HardwareProfile } from "../inference/fit";
import {
  isGatewayRunning,
  type ConnectedMobilePeer,
  type RemoteAvailableModel,
} from "../gateway";
import type { PhoneReport, RemoteWorkCopy, TerminalSessionList, WorkActions } from "@stoa/core/protocol";
import type { DesktopHostCapabilities } from "../gateway-protocol";
import type { GmailSession } from "../gmail";
import type { RemoteDesktopConfig } from "../remote-client";
import { hasFailed, type TaskActivity } from "../task-state";
import {
  type DoneAlert,
  forgetSavedThread,
  isThreadSaved,
  LOADED_THREAD_LIMIT,
  type MidStreamBehavior,
  type ProcessView,
} from "../storage";
import { detectDefaultLocale, getStrings, tr, type Locale, type UiStrings } from "../i18n";
import type { McpRegistryConnection, McpRegistryEntry } from "../mcp-registry";
import type { StdioMcpConnection } from "../mcp-stdio";
import { MODELS, type ModelSpec } from "../inference/models";
import { DEFAULT_BASE_URL, PRESETS } from "../inference/presets";
import { setProviderFailoverOrder } from "../inference/provider-pool";
import { CLOUD_CONTEXT_TOKENS } from "../harness/context-window";
import { sessionContextTokens, type AttachedDocument } from "../harness/rag";
import type { ComposerInput, PersistedState } from "../storage";
import type { TaskRecord } from "../schedule";
import type { NoticeAction } from "../notice-duration";
import { pushAppNotification } from "../notifications";
import { folderInCopy } from "@stoa/core/work-copy";
import { applyThemePreference, type ThemePreference } from "../theme";
import type { SearchApiProvider } from "../web";
import type {
  ArtifactItem,
  ReasoningEffort,
  ChatMessage,
  CloudConfig,
  EngineBackend,
  ImageAttachment,
  MemoryItem,
  RouteTarget,
  ServerStatus,
  Session,
} from "../types";

let seq = 1;
export const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

export function makeSession(title = ""): Session {
  return { id: nextId("session"), title, messages: [], updatedAt: Date.now() };
}

/**
 * Reuses an existing empty thread instead of spawning duplicate "New Thread" rows,
 * matching ChatGPT / Claude Desktop behavior.
 */
export function openOrCreateEmptyThread(store: AppStore): Session {
  // It would otherwise open unseen behind them
  store.drawerOpen.set(false);
  store.searchOpen.set(false);
  const existingEmpty = store
    .sessions()
    .find(
      (s) =>
        s.messagesLoaded !== false &&
        s.messages.length === 0 &&
        !store.queued().some((q) => q.sessionId === s.id) &&
        !store.startingIds().includes(s.id),
    );
  if (existingEmpty) {
    batch(() => {
      store.activeSessionId.set(existingEmpty.id);
      store.mainView.set("chat");
    });
    return existingEmpty;
  }
  const s = makeSession();
  batch(() => {
    if (store.localThreadsStash()) store.phoneThreadIds.update((ids) => [...ids, s.id]);
    store.sessions.set([s, ...store.sessions()]);
    store.activeSessionId.set(s.id);
    store.mainView.set("chat");
  });
  return s;
}

export function parsePort(url: string): number {
  const m = url.match(/:(\d+)/);
  return m ? Number(m[1]) : 8080;
}

export interface QueuedItem {
  id: string;
  sessionId: string;
  text: string;
  /** The running reply reads it between two steps; everything else waits for the reply to end. */
  supplement: boolean;
}

export type Overlays = Readonly<Record<string, StreamingOverlay>>;

export interface OwnWork {
  runningIds: readonly string[];
  /** The text being written, by thread. */
  overlays: Overlays;
  queued: QueuedItem[];
}
const NO_WORK: OwnWork = { runningIds: [], overlays: {}, queued: [] };

export interface ThreadValue<T> {
  /** The value of the open thread. */
  (): T;
  /** Reactive map of all threads' values (used by persistence effects so background updates flush). */
  all: () => Record<string, T>;
  of: (threadId: string) => T;
  /** Without an id the open thread is meant; anything asynchronous has to name its thread. */
  set: (value: T, threadId?: string) => void;
  update: (fn: (value: T) => T, threadId?: string) => void;
  move: (from: string, to: string) => void;
  forget: (threadIds: string[]) => void;
}

/** What is typed or attached belongs to one thread and waits there while another is open. */
function perThread<T>(activeId: () => string, empty: T): ThreadValue<T> {
  const values = signal<Record<string, T>>({});
  const of = (id: string) => values()[id] ?? empty;
  const active = computed(() => of(activeId()));
  const set = (value: T, id = activeId()) => values.update((all) => ({ ...all, [id]: value }));
  return Object.assign(active, {
    all: () => values(),
    of,
    set,
    update: (fn: (value: T) => T, id = activeId()) => set(fn(of(id)), id),
    move: (from: string, to: string) => {
      const { [from]: moved, ...rest } = values();
      if (from !== to && moved !== undefined) values.set({ ...rest, [to]: moved });
    },
    forget: (ids: string[]) =>
      values.update((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !ids.includes(id)))),
  });
}

/** A thread has no title of its own until something is said in it. */
export function titleOf(session: Pick<Session, "title"> | null | undefined, t: UiStrings): string {
  return session?.title || t.newThread;
}

export type ComposerPopoverId = "plus" | "model" | "perm" | "controls";

export function createAppStore(mobile: boolean) {
  const firstSession = makeSession();
  const sessions = signal<Session[]>([firstSession]);
  const activeSessionId = signal<string>(firstSession.id);
  const searchOpen = signal<boolean>(false);
  const activePopover = signal<ComposerPopoverId | null>(null);
  const openPopover = (id: ComposerPopoverId) => activePopover.set(id);
  const togglePopover = (id: ComposerPopoverId) =>
    activePopover.update((cur) => (cur === id ? null : id));
  const closePopover = () => activePopover.set(null);
  const modelsSubTab = signal<"local" | "cloud">("local");
  const mainView = signal<"chat" | "scheduled">("chat");
  const rightDockTab = signal<RightDockTab>("files");
  const activeArtifact = signal<ArtifactItem | null>(null);
  /** The message a search led to, until it is in view. */
  const jumpToMessage = signal<{ sessionId: string; messageId: string } | null>(null);
  const jumpTargetIn = (sessionId: string): string | null => {
    const target = jumpToMessage();
    return target?.sessionId === sessionId ? target.messageId : null;
  };
  const jumpToFile = signal<{ path: string; line?: number } | null>(null);
  const memories = signal<MemoryItem[]>([]);
  const scheduledTasks = signal<TaskRecord[]>([]);
  const sidebarOpen = signal<boolean>(!mobile);
  const drawerOpen = signal<boolean>(false);
  const drawerTab = signal<SettingsTab>("general");
  const themePref = signal<ThemePreference>("system");
  const locale = signal<Locale>(detectDefaultLocale());
  const t = computed(() => getStrings(locale()));

  const baseUrl = signal<string>(DEFAULT_BASE_URL);
  const routeTarget = signal<RouteTarget>("local");
  const engineBackend = signal<EngineBackend>("llama.cpp");
  const cloudConfig = signal<CloudConfig>({ ...DEFAULT_CLOUD, apiKey: "" });
  const cloudProviderKeys = signal<Record<string, string>>({});
  const cloudProviderUrls = signal<Record<string, string>>({});
  const cloudProviderModels = signal<Record<string, string[]>>({});
  const providerFailoverOrder = signal<string[]>([]);
  const settingsSearchQuery = signal<string>("");
  const hardware = signal<HardwareProfile>(buildHardwareProfile(16, false));
  const activePresetId = signal<string>(PRESETS[0].id);
  const enableThinking = signal<boolean>(PRESETS[0].enableThinking);
  const reasoningEffort = signal<ReasoningEffort>(PRESETS[0].enableThinking ? "high" : "none");
  const cachePrompt = signal<boolean>(PRESETS[0].cachePrompt);
  const contextMode = signal<ContextMode>("32k-q8");
  const cpuMoeOffload = signal<boolean>(true);
  const ecoMode = signal<boolean>(false);
  const idleUnloadMins = signal<number>(10);
  /** The trial interface that shows one item at a time; desktop only for now. */
  const specMode = signal<SpecMode>("ngram");
  const autoRoute = signal<boolean>(true);
  const localRag = signal<boolean>(true);
  const strictJson = signal<boolean>(false);
  const toolsEnabled = signal<boolean>(true);
  const webSearchEnabled = signal<boolean>(true);
  const chromeMcpAutoConnect = signal<boolean>(false);
  const simulatorEnabled = signal<boolean>(true);
  const searchApiProvider = signal<SearchApiProvider>("none");
  const searchApiKey = signal<string>("");
  const permissionMode = signal<"ask" | "readonly" | "auto">("ask");
  /** A phone may lift the read-only it set itself, but not the one of the computer. */
  const isReadonlyFromPhone = signal(false);
  /** The mode picked for each CLI; one that is missing goes by its own setting. */
  const cliModes = signal<Record<string, string>>({});
  const midStreamBehavior = signal<MidStreamBehavior>("supplement");
  const notifyDone = signal<DoneAlert>("background");
  const notifyApproval = signal(true);
  const notifyQuestion = signal(true);
  const processView = signal<ProcessView>("auto");
  const workspacePanelOpen = signal<boolean>(false);
  const autoStartModel = signal<boolean>(true);
  const gatewayAutoStart = signal<boolean>(false);
  const phoneAccess = signal<boolean>(false);
  /** Whether paired phones may see this screen and click or type on it. */
  const phoneScreenControl = signal<boolean>(false);
  /** The keychain did not give out the saved pairing, so phones stay off until it does or it is renewed. */
  const pairingUnreadable = signal(false);
  const backgroundMode = signal<boolean>(true);
  const cloudVoice = signal<boolean>(false);
  const lastModelId = signal<string>("");
  const customSkills = signal<CustomSkill[]>(DEFAULT_CUSTOM_SKILLS);
  const mcpRegistryEntries = signal<McpRegistryEntry[]>([]);
  const mcpRegistryConns = signal<McpRegistryConnection[]>([]);
  const chromeMcpConn = signal<StdioMcpConnection | null>(null);
  const gmailSession = signal<GmailSession | null>(null);
  const remoteDevices = signal<RemoteDesktopConfig[]>([]);
  const activeRemoteDeviceId = signal<string | null>(null);
  const remoteDesktop = computed<RemoteDesktopConfig | null>(() => {
    const list = remoteDevices();
    if (list.length === 0) return null;
    const aid = activeRemoteDeviceId();
    return list.find((d) => d.id === aid) ?? list[0] ?? null;
  });
  /** This device's own threads, set aside while `sessions` mirrors a paired desktop. */
  const localThreadsStash = signal<{ sessions: Session[]; activeSessionId: string } | null>(null);
  /** What this device answers itself. While a desktop is mirrored, the signals on screen show the desktop's work. */
  const ownWork = signal<OwnWork>(NO_WORK);
  /** Threads started on this phone that the paired desktop does not list yet. */
  const phoneThreadIds = signal<string[]>([]);
  const remoteConnected = signal<boolean>(false);
  const remoteLastError = signal<string>("");
  const remoteRetryNonce = signal<number>(0);
  const remoteAvailableModels = signal<RemoteAvailableModel[]>([]);
  const remoteAutoRoute = signal<boolean>(true);
  /** How many milliseconds this phone's clock is ahead of the computer's. */
  const remoteClockGap = signal<number>(0);
  const remoteModelName = signal<string>("");
  const remoteWorkspaceDir = signal<string>("");
  const remotePermissionMode = signal<"readonly" | "ask" | "auto">("ask");
  /** "Look only" was set at the computer, so a phone cannot lift it. */
  const remotePermissionLocked = signal(false);
  const remoteCliPermission = signal<{ name: string; mode: string } | null>(null);
  const remoteWebSearchEnabled = signal<boolean>(false);
  const remoteEnableThinking = signal<boolean>(true);
  const remoteHostCapabilities = signal<DesktopHostCapabilities | null>(null);
  const remoteRttMs = signal<number | null>(null);
  const customRelayUrl = signal<string>("");
  const compareModalPrompt = signal<string | null>(null);
  const gatewayRunning = signal<boolean>(isGatewayRunning());
  const connectedMobilePeers = signal<ConnectedMobilePeer[]>([]);
  const maxTokens = signal<number>(PRESETS[0].maxTokens);
  const temperature = signal<number>(PRESETS[0].temperature);
  const systemPrompt = signal<string>(PRESETS[0].systemPrompt);
  const customSystemPrompt = signal<string>("");
  const workspaceDir = signal<string>("");
  const workspaceFiles = signal<string[]>([]);
  const customModels = signal<ModelSpec[]>([]);
  const allModels = computed(() => [...MODELS, ...customModels()]);

  const cachedModels = signal<Record<string, LocalModelPaths>>({});
  const externalGgufs = signal<DiscoveredGguf[]>([]);
  const runningModelId = signal<string | null>(null);
  const busyModelId = signal<string | null>(null);
  const downloadProgress = signal<DownloadProgress | null>(null);
  const engineRssMb = signal<number | null>(null);
  const engineLog = signal<string>("");
  const status = signal<ServerStatus>({
    state: "checking",
    modelName: "Checking…",
    detail: "",
  });
  const notice = signal<string>("");
  const isNoticeFailure = signal(false);
  const noticeAction = signal<NoticeAction | null>(null);
  /** Stands apart from the notices, so that a later one cannot take the way back away. */
  const undoOffer = signal<{ text: string; undo: () => void } | null>(null);
  const isCliSelected = computed(() => routeTarget() === "cloud" && cloudConfig().baseUrl.startsWith("cli://"));
  /** The permissions of the CLI that is selected; null for other models, which go by `permissionMode`. */
  const cliPermission = computed(() => {
    const id = isCliSelected() ? parseCliBaseUrl(cloudConfig().baseUrl) : null;
    return id ? cliPermissionState(id, cliModes()[id]) : null;
  });
  const pickCliMode = (id: string, mode: string | null) =>
    cliModes.update(({ [id]: _, ...others }) => (mode ? { ...others, [id]: mode } : others));
  /** Subscriptions whose command-line tool is installed and signed in. */
  const readyClis = computed(() =>
    (detectedCliAgents() ?? []).filter(
      (c) => c.installed && c.authStatus === "ready" && c.discoveredModels.length > 0,
    ),
  );

  const draft = perThread(activeSessionId, "");
  const pendingImages = perThread<ImageAttachment[]>(activeSessionId, []);
  const attachedDocs = perThread<AttachedDocument[]>(activeSessionId, []);
  /** The threads that are being answered, the one that began first in front. */
  const runningIds = signal<readonly string[]>([]);
  const overlays = signal<Overlays>({});
  const isGenerating = computed(() => runningIds().length > 0);
  const isOpenRunning = computed(() => runningIds().includes(activeSessionId()));
  const streamingOverlay = computed(() => overlays()[activeSessionId()] ?? null);
  const progressStep = signal<number>(0);
  const progressDots = computed(() => ".".repeat((progressStep() % 3) + 1));
  const canSend = computed(() => draft().trim().length > 0 || pendingImages().length > 0);
  const quickAskOpen = signal<boolean>(false);
  const hydrated = signal<boolean>(false);
  /** Nothing was saved before this start, and by now it is known what this computer has. */
  const isFirstUse = signal<boolean>(false);
  /** The saved threads, settings or keys are still being read. What is sent meanwhile waits for them. */
  const isLaunching = signal<boolean>(false);
  const isFileDragOver = signal<boolean>(false);
  /** What was sent while a reply was being written, in the order it will be dealt with. */
  const queued = signal<QueuedItem[]>([]);
  /** Desktop: threads phones opened or started, newest first. */
  const remoteThreadIds = signal<string[]>([]);
  /** On the computer: replies whose changes and pages phones opened. */
  const remoteOpenWorks = signal<OpenWork[]>([]);
  /** On the computer: replies of which phones want to know again what can be done with them. */
  const remoteAskedActions = signal<OpenWork[]>([]);
  /** Threads whose request was accepted but has no message yet, e.g. while their model starts. */
  const startingIds = signal<readonly string[]>([]);
  /** Conversations held with command-line programs outside Stoa: this computer's, or the paired one's. */
  const terminalSessions = signal<TerminalSessionList>({ state: "idle", list: [] });
  /** A phone is looking at them. */
  const isTerminalListWanted = signal(false);
  /** What phones are told about the last things they had this computer do. */
  const phoneReports = signal<PhoneReport[]>([]);
  /** What can be done with the changes that are looked at, by reply. */
  const workActions = signal<Record<string, WorkActions>>({});
  /** On a phone: the threads and replies it had the computer do something with, until it is told what came of it. */
  const awaitedReports = signal<string[]>([]);
  /** Those of which nobody knows whether they arrived. They may be asked again, and a report on them is still shown. */
  const unconfirmedReports = signal<string[]>([]);
  /** On a phone: where the computer's threads work, and where a new one is to. */
  const remotePlaces = signal<Record<string, RemotePlace>>({});
  /** Folders of the computer to choose from; null while it is a version that cannot be asked for one. */
  const remoteFolders = signal<string[] | null>(null);
  /** On a phone: what is missing of the computer's threads, by thread. */
  const remoteCuts = signal<Record<string, RemoteCut>>({});
  /** On a phone: how many threads of the computer are not listed here. */
  const remoteHiddenThreads = signal(0);
  /** A phone command failed, so what the phone shows may not be what the desktop has. */
  const remoteStateStale = signal(false);
  /** What waits for the user, the oldest first. A thread can have several of each. */
  const approvals = signal<readonly PendingApprovalState[]>([]);
  const questions = signal<readonly PendingAskUserState[]>([]);
  const webSetups = signal<readonly PendingWebSetupState[]>([]);
  /** On a phone: threads of the computer that wait for the user. Only one request at a time is sent. */
  const remoteWaitingIds = signal<readonly string[]>([]);
  /** The thread whose request is shown: the open one, or whichever has waited longest. */
  const askingId = computed(() => {
    const ids = [...approvals(), ...questions()].map((ask) => ask.sessionId);
    return ids.includes(activeSessionId()) ? activeSessionId() : (ids[0] ?? null);
  });
  const pendingApproval = computed(() => approvals().find((a) => a.sessionId === askingId()) ?? null);
  const pendingAskUser = computed(() => questions().find((q) => q.sessionId === askingId()) ?? null);
  /** The question the open thread shows; a request that waits there too is shown first. */
  const openQuestion = computed(() => {
    const asked = pendingApproval() ? null : pendingAskUser();
    return asked?.sessionId === activeSessionId() ? asked : null;
  });
  const pendingWebSetup = computed(() => webSetups()[0] ?? null);
  /** True when a fullscreen drawer/sheet/modal is covering the conversation page. */
  const overlayActive = signal<boolean>(false);
  /** Requests the user has been shown. On a phone they are not raised again over what is opened next. */
  const shownAskIds = signal<readonly string[]>([]);
  /** The page shows approvals and questions itself, so no dialog may cover it or answer them. */
  const asksInPage = computed(() => {
    if (mobile) {
      const askId = (pendingApproval() ?? pendingAskUser())?.id;
      return remoteDesktop() !== null && (!overlayActive() || (askId !== undefined && shownAskIds().includes(askId)));
    }
    return !overlayActive() && isGenerating() && !drawerOpen();
  });

  const taskActivity = computed<TaskActivity>(() => ({
    runningIds: runningIds(),
    needsUserIds: [
      ...[...approvals(), ...questions(), ...webSetups()].map((ask) => ask.sessionId),
      ...remoteWaitingIds(),
    ],
    queuedIds: [...queued().map((q) => q.sessionId), ...startingIds()],
  }));
  const shortcutsOpen = signal(false);

  const activeSession = computed(
    () => sessions().find((s) => s.id === activeSessionId()) ?? sessions()[0],
  );

  /** Where the open thread works: its folder, or the copy it has of it. */
  const openFolder = computed(() => {
    const copy = activeSession()?.workCopy;
    return copy && copy.project === workspaceDir() ? folderInCopy(copy) : workspaceDir();
  });

  const isEmptyThread = computed(
    () => activeSession().messagesLoaded !== false && activeSession().messages.length === 0,
  );

  const currentModelDisplay = computed(() => {
    if (routeTarget() === "cloud") {
      const { baseUrl, model } = cloudConfig();
      const provider = detectCloudProvider(baseUrl, cloudProviderUrls());
      const refused = provider && cliRefusedModels()[provider.id];
      if (refused?.wanted !== model) return providerModelName(provider?.id, model);
      return refused.used ? providerModelName(provider?.id, refused.used) : (provider?.label ?? model);
    }
    const running = allModels().find((m) => m.id === runningModelId());
    if (running) return running.name;
    if (status().state === "online" && status().modelName) {
      const lower = status().modelName.toLowerCase();
      const matched = allModels().find(
        (m) =>
          lower.includes(m.id.toLowerCase()) ||
          lower.includes(m.name.toLowerCase()) ||
          (m.hfFileHint && lower.includes(m.hfFileHint.toLowerCase())),
      );
      return matched ? matched.name : cleanModelDisplayName(status().modelName);
    }
    return t().selectModel;
  });

  const estimatedContextTokens = computed(() => {
    const session = activeSession();
    return session.messages.length === 0 ? 0 : Math.max(1, sessionContextTokens(session));
  });

  const localContextTokens = computed(() =>
    contextMode() === "64k-q4" ? 65536 : contextMode() === "16k" ? 16384 : 32768,
  );

  /** The room of the model that will answer, or null where this app does not manage it. */
  const contextWindowTokens = computed(() => {
    // A CLI shortens its own conversation, and a paired computer that of its threads
    if (isCliSelected() || remoteDesktop()) return null;
    return routeTarget() === "cloud" ? CLOUD_CONTEXT_TOKENS : localContextTokens();
  });

  const contextOccupancyLabel = computed(() => {
    const estTokens = estimatedContextTokens();
    const windowTokens = contextWindowTokens();
    if (estTokens === 0 || windowTokens === null) return "";
    const windowK = routeTarget() === "cloud" ? windowTokens / 1000 : windowTokens / 1024;
    const tokStr = estTokens >= 1000 ? `${(estTokens / 1000).toFixed(1)}k` : `${estTokens}`;
    return `${tokStr} / ${Math.round(windowK)}K`;
  });

  const contextPercent = computed(() => {
    const windowTokens = contextWindowTokens();
    if (windowTokens === null) return 0;
    return Math.min(100, Math.round((estimatedContextTokens() / windowTokens) * 100));
  });

  return {
    sessions,
    activeSessionId,
    searchOpen,
    activePopover,
    openPopover,
    togglePopover,
    closePopover,
    modelsSubTab,
    mainView,
    rightDockTab,
    activeArtifact,
    jumpToFile,
    jumpToMessage,
    jumpTargetIn,
    memories,
    scheduledTasks,
    sidebarOpen,
    drawerOpen,
    drawerTab,
    themePref,
    locale,
    t,
    baseUrl,
    routeTarget,
    engineBackend,
    cloudConfig,
    cloudProviderKeys,
    cloudProviderUrls,
    cloudProviderModels,
    providerFailoverOrder,
    settingsSearchQuery,
    estimatedContextTokens,
    contextPercent,
    hardware,
    activePresetId,
    enableThinking,
    reasoningEffort,
    cachePrompt,
    contextMode,
    localContextTokens,
    cpuMoeOffload,
    ecoMode,
    idleUnloadMins,
    specMode,
    autoRoute,
    localRag,
    strictJson,
    toolsEnabled,
    webSearchEnabled,
    chromeMcpAutoConnect,
    simulatorEnabled,
    searchApiProvider,
    searchApiKey,
    permissionMode,
    isReadonlyFromPhone,
    cliModes,
    isCliSelected,
    cliPermission,
    midStreamBehavior,
    notifyDone,
    notifyApproval,
    notifyQuestion,
    processView,
    workspacePanelOpen,
    autoStartModel,
    gatewayAutoStart,
    phoneAccess,
    phoneScreenControl,
    pairingUnreadable,
    backgroundMode,
    cloudVoice,
    lastModelId,
    customSkills,
    mcpRegistryEntries,
    mcpRegistryConns,
    chromeMcpConn,
    gmailSession,
    remoteDevices,
    activeRemoteDeviceId,
    remoteDesktop,
    localThreadsStash,
    ownWork,
    phoneThreadIds,
    remoteConnected,
    remoteLastError,
    remoteRetryNonce,
    remoteAvailableModels,
    remoteAutoRoute,
    remoteClockGap,
    remoteModelName,
    remoteWorkspaceDir,
    remotePermissionMode,
    remotePermissionLocked,
    remoteCliPermission,
    remoteWebSearchEnabled,
    remoteEnableThinking,
    remoteHostCapabilities,
    remoteRttMs,
    customRelayUrl,
    compareModalPrompt,
    gatewayRunning,
    connectedMobilePeers,
    maxTokens,
    temperature,
    systemPrompt,
    customSystemPrompt,
    workspaceDir,
    openFolder,
    workspaceFiles,
    customModels,
    allModels,
    cachedModels,
    externalGgufs,
    runningModelId,
    busyModelId,
    downloadProgress,
    engineRssMb,
    engineLog,
    status,
    notice,
    isNoticeFailure,
    noticeAction,
    undoOffer,
    pickCliMode,
    readyClis,
    draft,
    pendingImages,
    attachedDocs,
    runningIds,
    overlays,
    isGenerating,
    isOpenRunning,
    streamingOverlay,
    progressStep,
    progressDots,
    canSend,
    quickAskOpen,
    hydrated,
    isFirstUse,
    isLaunching,
    isFileDragOver,
    queued,
    remoteThreadIds,
    remoteOpenWorks,
    remoteAskedActions,
    remoteHiddenThreads,
    remoteCuts,
    terminalSessions,
    phoneReports,
    remotePlaces,
    awaitedReports,
    unconfirmedReports,
    workActions,
    remoteFolders,
    isTerminalListWanted,
    startingIds,
    remoteStateStale,
    approvals,
    questions,
    webSetups,
    remoteWaitingIds,
    pendingApproval,
    pendingAskUser,
    pendingWebSetup,
    overlayActive,
    asksInPage,
    shownAskIds,
    openQuestion,
    taskActivity,
    shortcutsOpen,
    activeSession,
    isEmptyThread,
    currentModelDisplay,
    contextOccupancyLabel,
  };
}

export type AppStore = ReturnType<typeof createAppStore>;

/** What the computer did not send of a thread. */
/** Where a thread of the computer works, as a phone knows it. */
export interface RemotePlace {
  folder: string;
  copy: RemoteWorkCopy | null;
  /** Picked on this phone; it goes along with the first request. */
  chosen?: string;
}

export interface RemoteCut {
  /** Older messages that are only on the computer. */
  omitted: number;
  /** The computer may send more once this thread is asked for. */
  isPartial: boolean;
}

function messageChars(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += m.content.length + (m.reasoning?.length ?? 0) + (m.error?.length ?? 0);
    if (m.images) {
      for (const img of m.images) total += img.dataUrl.length;
    }
    if (m.toolCalls) {
      for (const tc of m.toolCalls) total += (tc.args?.length ?? 0) + (tc.result?.length ?? 0);
    }
  }
  return total;
}

/** Whether a phone's copy of an unchanged thread holds more than what the computer sent now. */
function holdsMore(before: Session, sent: Session, cut: RemoteCut | undefined): boolean {
  if (sent.messagesLoaded === false) return true;
  if (!cut?.isPartial) return false;
  const more = before.messages.length - sent.messages.length;
  return more > 0 || (more === 0 && messageChars(before.messages) > messageChars(sent.messages));
}

/** The phone's own copy, with the work it asked for. */
function withSentWork(before: Session, sent: Session): ChatMessage[] {
  const works = new Map(sent.messages.flatMap((m) => (m.work ? [[m.id, m.work] as const] : [])));
  const kept = before.messages.map((m) => (m.work || works.has(m.id) ? { ...m, work: works.get(m.id) } : m));
  // The phone holds the newest ones, so what it lacks is older
  const known = new Set(kept.map((m) => m.id));
  return [...sent.messages.filter((m) => !known.has(m.id)), ...kept];
}

/**
 * Replaces the visible threads with a paired desktop's, keeping this device's own aside.
 */
export function mirrorRemoteSessions(
  store: AppStore,
  sessions: Session[],
  activeId: string,
  cuts: Record<string, RemoteCut> = {},
): void {
  batch(() => {
    const wasMirroring = store.localThreadsStash() !== null;
    if (!store.localThreadsStash()) {
      store.localThreadsStash.set({
        sessions: store.sessions(),
        activeSessionId: store.activeSessionId(),
      });
    }
    const shownBefore = new Map(store.sessions().map((s) => [s.id, s]));
    const listedIds = new Set(
      sessions.filter((s) => s.messages.length > 0 || s.messagesLoaded === false).map((s) => s.id),
    );
    store.phoneThreadIds.update((ids) => ids.filter((id) => shownBefore.has(id) && !listedIds.has(id)));
    const started = store.phoneThreadIds().flatMap((id) => shownBefore.get(id) ?? []);
    const startedIds = new Set(started.map((s) => s.id));
    // Only the title or fewer messages came: what this phone already read stays, unless the thread moved on
    const cutsBefore = store.remoteCuts();
    const cutsNow = { ...cuts };
    const listed = sessions.map((s) => {
      const before = shownBefore.get(s.id);
      const isCurrent = before?.messagesLoaded !== false && before?.updatedAt === s.updatedAt;
      if (!wasMirroring || !before || !isCurrent || !holdsMore(before, s, cuts[s.id])) return s;
      const messages = withSentWork(before, s);
      const cut = cutsBefore[s.id] ?? { omitted: 0, isPartial: false };
      const added = messages.length - before.messages.length;
      cutsNow[s.id] = { ...cut, omitted: Math.max(0, cut.omitted - added) };
      return { ...s, messages, messagesLoaded: true };
    });
    store.remoteCuts.set(cutsNow);
    const shown = [...started, ...listed.filter((s) => !startedIds.has(s.id))];
    store.sessions.set(shown);
    if (!shown.some((s) => s.id === store.activeSessionId())) {
      const nextActive = activeId || shown[0]?.id || sessions[0]?.id;
      if (nextActive) store.activeSessionId.set(nextActive);
    }
  });
}

/** Shows what this device is doing itself, instead of what a paired desktop did. */
export function showOwnWork(store: AppStore, work: Partial<OwnWork> = untracked(store.ownWork)): void {
  const { runningIds, overlays, queued } = work;
  batch(() => {
    if (runningIds) store.runningIds.set(runningIds);
    if (overlays) store.overlays.set(overlays);
    if (queued) store.queued.set(queued);
  });
}

/** Drops the mirrored desktop threads and brings this device's own back. */
export function restoreLocalSessions(store: AppStore): void {
  showOwnWork(store);
  store.remoteHiddenThreads.set(0);
  const own = store.localThreadsStash();
  if (!own) return;
  batch(() => {
    store.sessions.set(own.sessions);
    store.activeSessionId.set(own.activeSessionId);
    store.localThreadsStash.set(null);
    store.phoneThreadIds.set([]);
    store.remoteCuts.set({});
  });
}

const isThreadBusy = (store: AppStore, id: string): boolean =>
  store.runningIds().includes(id) ||
  store.startingIds().includes(id) ||
  store.queued().some((q) => q.sessionId === id);

const LOST_ATTACHMENTS_NOTICE_MS = 10_000;

const joined = <T,>(first: T[], then: T[]): T[] => (then.length > 0 ? [...first, ...then] : first);

export function hydrateAppStore(
  store: AppStore,
  persisted: PersistedState | null,
  onWorkspaceRestored: (dir: string) => void,
): void {
  if (!persisted) return;
  batch(() => {
    if (persisted.sessions.length > 0) {
    // Prune duplicate empty threads (keep at most one), but none that has something typed or attached
    let keptEmpty = false;
    const cleaned = persisted.sessions.filter((s) => {
      if (s.messages.length > 0 || s.messagesLoaded === false || persisted.composer[s.id]) return true;
      if (!keptEmpty) {
        keptEmpty = true;
        return true;
      }
      return false;
    });
    const finalSessions = cleaned.length > 0 ? cleaned : [persisted.sessions[0]];
    const firstId = store.activeSessionId();
    const savedIds = new Set(finalSessions.map((s) => s.id));
    // Something was sent before the saved threads were read
    const started = store
      .sessions()
      .filter((s) => !savedIds.has(s.id) && (s.messages.length > 0 || isThreadBusy(store, s.id)));
    store.sessions.set([...started, ...finalSessions]);
    if (!started.some((s) => s.id === firstId)) {
      const activeValid = savedIds.has(persisted.activeSessionId);
      store.activeSessionId.set(activeValid ? persisted.activeSessionId : finalSessions[0].id);
      // Typed or attached before the saved threads were read
      for (const value of [store.draft, store.pendingImages, store.attachedDocs]) {
        value.move(firstId, store.activeSessionId());
      }
    }
    for (const [id, saved] of Object.entries(persisted.composer)) {
      store.draft.update((now) => [saved.draft, now].filter(Boolean).join("\n"), id);
      store.attachedDocs.update((now) => joined(saved.docs, now), id);
      store.pendingImages.update((now) => joined(saved.images, now), id);
    }
  }
  const s = persisted.settings;
  if (s.locale) store.locale.set(s.locale);
  if (s.themePref) {
    store.themePref.set(s.themePref);
    applyThemePreference(s.themePref);
  }
  store.baseUrl.set(s.baseUrl || DEFAULT_BASE_URL);
  store.routeTarget.set(s.routeTarget);
  store.modelsSubTab.set(store.routeTarget());
  store.engineBackend.set(s.engineBackend);
  store.cloudConfig.set({
    baseUrl: s.cloud.baseUrl,
    model: s.cloud.model,
    apiKey: "",
  });
  store.activePresetId.set(s.activePresetId);
  const preset = PRESETS.find((p) => p.id === s.activePresetId);
  if (preset) {
    store.maxTokens.set(preset.maxTokens);
    store.temperature.set(preset.temperature);
    store.systemPrompt.set(preset.systemPrompt);
  }
  if (typeof s.maxTokens === "number" && s.maxTokens > 0) {
    store.maxTokens.set(s.maxTokens);
  }
  if (typeof s.temperature === "number" && Number.isFinite(s.temperature)) {
    store.temperature.set(s.temperature);
  }
  if (s.customSystemPrompt) store.customSystemPrompt.set(s.customSystemPrompt);
  if (s.workspaceDir) {
    store.workspaceDir.set(s.workspaceDir);
    onWorkspaceRestored(s.workspaceDir);
  }
  if (Array.isArray(s.customModels) && s.customModels.length > 0) {
    store.customModels.set(s.customModels);
  }
  if (s.lastModelId) store.lastModelId.set(s.lastModelId);
  if (s.autoStartModel !== undefined) store.autoStartModel.set(s.autoStartModel);
  if (s.gatewayAutoStart !== undefined) store.gatewayAutoStart.set(s.gatewayAutoStart);
  if (s.phoneAccess !== undefined) store.phoneAccess.set(s.phoneAccess);
  store.phoneScreenControl.set(s.phoneScreenControl ?? false);
  if (s.backgroundMode !== undefined) store.backgroundMode.set(s.backgroundMode);
  if (s.cloudVoice !== undefined) store.cloudVoice.set(s.cloudVoice);
    if (s.webSearchEnabled !== undefined) store.webSearchEnabled.set(s.webSearchEnabled);
  if (s.chromeMcpAutoConnect !== undefined) store.chromeMcpAutoConnect.set(s.chromeMcpAutoConnect);
  if (s.simulatorEnabled !== undefined) store.simulatorEnabled.set(s.simulatorEnabled);
  if (s.searchApiProvider) store.searchApiProvider.set(s.searchApiProvider);
  if (s.permissionMode) store.permissionMode.set(s.permissionMode);
  store.isReadonlyFromPhone.set(s.isReadonlyFromPhone ?? false);
  store.cliModes.set(s.cliModes ?? {});
  // What the programs said last, until they say it again; what they said since the start is newer
  cliOwnModes.update((now) => ({ ...s.cliOwnModes, ...now }));
  store.midStreamBehavior.set(s.midStreamBehavior ?? "supplement");
  store.notifyDone.set(s.notifyDone ?? "background");
  store.notifyApproval.set(s.notifyApproval ?? true);
  store.notifyQuestion.set(s.notifyQuestion ?? true);
  store.processView.set(s.processView ?? "auto");
  if (s.cloudProviderUrls) store.cloudProviderUrls.set(s.cloudProviderUrls);
  if (s.cloudProviderModels) store.cloudProviderModels.set(s.cloudProviderModels);
  if (Array.isArray(s.providerFailoverOrder)) {
    store.providerFailoverOrder.set(s.providerFailoverOrder);
    setProviderFailoverOrder(s.providerFailoverOrder);
  }
  if (Array.isArray(s.customSkills)) store.customSkills.set(s.customSkills);
  // What was added before the saved ones were read stays
  const { memories, scheduledTasks } = s;
  if (Array.isArray(memories)) store.memories.update((now) => [...now, ...memories]);
  if (Array.isArray(scheduledTasks)) store.scheduledTasks.update((now) => [...now, ...scheduledTasks]);
  store.enableThinking.set(s.enableThinking);
  store.reasoningEffort.set(s.reasoningEffort ?? (s.enableThinking ? "high" : "none"));
  store.cachePrompt.set(s.cachePrompt);
  store.contextMode.set(s.contextMode);
  store.cpuMoeOffload.set(s.cpuMoeOffload);
  store.ecoMode.set(s.ecoMode);
  store.idleUnloadMins.set(s.idleUnloadMins);
  store.specMode.set(s.specMode);
  store.autoRoute.set(s.autoRoute);
  store.localRag.set(s.localRag);
    store.strictJson.set(s.strictJson);
    store.toolsEnabled.set(s.toolsEnabled);
  });
  for (const [sessionId, names] of Object.entries(persisted.lostAttachments ?? {})) {
    const text = tr(store.locale(), "notices.attachmentsLost", { names: names.join(", ") });
    store.notice.set(text);
    setTimeout(() => {
      if (store.notice() === text) store.notice.set("");
    }, LOST_ATTACHMENTS_NOTICE_MS);
    // Other notices at launch can take its place
    pushAppNotification({ category: "system", title: text, sessionId });
  }
}

export interface WaitingPrompt {
  id: string;
  sessionId: string;
  text: string;
  images: ImageAttachment[];
}

/**
 * Threads as they are written to disk: a reply still being written keeps what has arrived,
 * and a request that has not started is listed as such, so closing the app loses neither.
 */
export function threadsForDisk(
  sessions: Session[],
  running: Pick<OwnWork, "runningIds" | "overlays">,
  waiting: readonly WaitingPrompt[],
  notStarted: string,
): Session[] {
  return sessions.map((s) => {
    if (s.messagesLoaded === false) return s;
    let messages = s.messages;
    let updatedAt = s.updatedAt;
    const last = messages.at(-1);
    if (running.runningIds.includes(s.id) && last?.role === "assistant") {
      // Bump updatedAt deterministically once per turn so phones re-read after a crash
      // without rewriting index.json on every 3s streaming checkpoint tick.
      updatedAt = (s.updatedAt ?? 0) + 1;
      const overlay = running.overlays[s.id];
      const live = overlay?.msgId === last.id ? overlay : null;
      messages = [
        ...messages.slice(0, -1),
        {
          ...last,
          content: live?.content || last.content,
          reasoning: live?.reasoning || last.reasoning,
          interrupted: true,
        },
      ];
    }
    const own = waiting.filter((w) => w.sessionId === s.id);
    if (own.length > 0) {
      messages = [
        ...messages,
        ...own.flatMap((w): ChatMessage[] => [
          {
            id: w.id,
            role: "user",
            content: w.text,
            images: w.images.length > 0 ? w.images : undefined,
          },
          { id: `${w.id}-reply`, role: "assistant", content: "", error: notStarted },
        ]),
      ];
    }
    if (messages === s.messages) return s;
    const title = s.messages.length === 0 && own[0]?.text ? own[0].text.slice(0, 32) : s.title;
    return { ...s, title, messages, updatedAt };
  });
}

function composerInputs(store: AppStore, sessions: Session[]): Record<string, ComposerInput> {
  const inputs = sessions.map(({ id }): [string, ComposerInput] => [
    id,
    { draft: store.draft.of(id), docs: store.attachedDocs.of(id), images: store.pendingImages.of(id) },
  ]);
  return Object.fromEntries(
    inputs.filter(([, i]) => i.draft || i.docs.length > 0 || i.images.length > 0),
  );
}

/**
 * Takes the messages of threads that were not used lately out of memory. They are read again when
 * needed, so only those go whose file holds the same. `recentIds` starts with the newest.
 */
export function releaseIdleThreads(store: AppStore, recentIds: readonly string[], waitingIds: readonly string[]): void {
  if (store.localThreadsStash()) return;
  const inUse = new Set([
    store.activeSessionId(),
    ...store.runningIds(),
    ...store.startingIds(),
    ...store.queued().map((q) => q.sessionId),
    ...store.remoteThreadIds(),
    // The scheduler looks in there whether the last run failed
    ...store.scheduledTasks().flatMap((task) => (task.enabled && task.threadId ? [task.threadId] : [])),
    ...waitingIds,
  ]);
  const idle = store
    .sessions()
    .filter((s) => s.messagesLoaded !== false && s.messages.length > 0 && !inUse.has(s.id));
  const rank = (id: string) => (recentIds.includes(id) ? recentIds.indexOf(id) : recentIds.length);
  const released = idle
    .sort((a, b) => rank(a.id) - rank(b.id) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(LOADED_THREAD_LIMIT)
    .filter((s) => isThreadSaved(s.id, s.messages));
  if (released.length === 0) return;
  const gone = new Set(released);
  store.sessions.update((list) =>
    list.map((s) =>
      gone.has(s) ? { ...s, messages: [], messagesLoaded: false, failed: hasFailed(s) || undefined } : s,
    ),
  );
  for (const { id } of released) forgetSavedThread(id);
}

export function snapshotDrafts(store: AppStore): Record<string, string> {
  const stash = store.localThreadsStash();
  const sessions = stash?.sessions ?? store.sessions();
  const out: Record<string, string> = {};
  for (const s of sessions) {
    const text = store.draft.of(s.id);
    if (text) out[s.id] = text;
  }
  return out;
}

/**
 * Subscribes a reactive `effect()` to every signal serialized by `snapshotAppStore`
 * without allocating thread copies or composer maps on every keystroke.
 */
export function trackPersistedStoreSignals(store: AppStore): void {
  store.localThreadsStash();
  store.sessions();
  store.runningIds();
  store.activeSessionId();
  store.attachedDocs.all();
  store.pendingImages.all();
  store.locale();
  store.themePref();
  store.baseUrl();
  store.routeTarget();
  store.engineBackend();
  store.cloudConfig();
  store.activePresetId();
  store.customSystemPrompt();
  store.workspaceDir();
  store.customModels();
  store.lastModelId();
  store.autoStartModel();
  store.gatewayAutoStart();
  store.phoneAccess();
  store.phoneScreenControl();
  store.backgroundMode();
  store.cloudVoice();
  store.webSearchEnabled();
  store.chromeMcpAutoConnect();
  store.simulatorEnabled();
  store.searchApiProvider();
  store.permissionMode();
  store.isReadonlyFromPhone();
  store.cliModes();
  cliOwnModes();
  store.midStreamBehavior();
  store.notifyDone();
  store.notifyApproval();
  store.notifyQuestion();
  store.processView();
  store.cloudProviderUrls();
  store.cloudProviderModels();
  store.providerFailoverOrder();
  store.temperature();
  store.maxTokens();
  store.customSkills();
  store.memories();
  store.scheduledTasks();
  store.enableThinking();
  store.reasoningEffort();
  store.cachePrompt();
  store.contextMode();
  store.cpuMoeOffload();
  store.ecoMode();
  store.idleUnloadMins();
  store.specMode();
  store.autoRoute();
  store.localRag();
  store.strictJson();
  store.toolsEnabled();
}

export function snapshotAppStore(
  store: AppStore,
  waiting: readonly WaitingPrompt[] = [],
): PersistedState {
  // While a paired desktop is mirrored, only this device's own threads are persisted.
  const stash = store.localThreadsStash();
  const running = stash
    ? untracked(store.ownWork)
    : { runningIds: store.runningIds(), overlays: untracked(store.overlays) };
  const own = {
    sessions: threadsForDisk(
      stash?.sessions ?? store.sessions(),
      running,
      waiting,
      tr(store.locale(), "task.notStarted"),
    ),
    activeSessionId: stash?.activeSessionId ?? store.activeSessionId(),
  };
  return {
    ...own,
    composer: composerInputs(store, own.sessions),
    streamingSessionIds: running.runningIds,
    settings: {
      locale: store.locale(),
      themePref: store.themePref(),
      baseUrl: store.baseUrl(),
      routeTarget: store.routeTarget(),
      engineBackend: store.engineBackend(),
      cloud: {
        baseUrl: store.cloudConfig().baseUrl,
        model: store.cloudConfig().model,
      },
      activePresetId: store.activePresetId(),
      customSystemPrompt: store.customSystemPrompt(),
      workspaceDir: store.workspaceDir(),
      customModels: store.customModels(),
      lastModelId: store.lastModelId(),
      autoStartModel: store.autoStartModel(),
      gatewayAutoStart: store.gatewayAutoStart(),
      phoneAccess: store.phoneAccess(),
      phoneScreenControl: store.phoneScreenControl(),
      backgroundMode: store.backgroundMode(),
      cloudVoice: store.cloudVoice(),
      webSearchEnabled: store.webSearchEnabled(),
      chromeMcpAutoConnect: store.chromeMcpAutoConnect(),
      simulatorEnabled: store.simulatorEnabled(),
      searchApiProvider: store.searchApiProvider(),
      permissionMode: store.permissionMode(),
      isReadonlyFromPhone: store.isReadonlyFromPhone(),
      cliModes: store.cliModes(),
      cliOwnModes: cliOwnModes(),
      midStreamBehavior: store.midStreamBehavior(),
      notifyDone: store.notifyDone(),
      notifyApproval: store.notifyApproval(),
      notifyQuestion: store.notifyQuestion(),
      processView: store.processView(),
      cloudProviderUrls: store.cloudProviderUrls(),
      cloudProviderModels: store.cloudProviderModels(),
      providerFailoverOrder: store.providerFailoverOrder(),
      temperature: store.temperature(),
      maxTokens: store.maxTokens(),
      customSkills: store.customSkills(),
      memories: store.memories(),
      scheduledTasks: store.scheduledTasks(),
      enableThinking: store.enableThinking(),
      reasoningEffort: store.reasoningEffort(),
      cachePrompt: store.cachePrompt(),
      contextMode: store.contextMode(),
      cpuMoeOffload: store.cpuMoeOffload(),
      ecoMode: store.ecoMode(),
      idleUnloadMins: store.idleUnloadMins(),
      specMode: store.specMode(),
      autoRoute: store.autoRoute(),
      localRag: store.localRag(),
      strictJson: store.strictJson(),
      toolsEnabled: store.toolsEnabled(),
    },
  };
}
