import { batch, cleanup, Clipboard, computed, effect, keyboardFrame, lifecycle, mount, safeArea, signal, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import {
  BackHandler,
  isAvailable as isMobileNative,
} from "nsh/mobile";
import { checkAndDownloadOta } from "./src/ota-updater";
import { restoreKvSlot, saveKvSlot } from "./src/client";
import {
  CLOUD_PROVIDERS,
  isCloudConfigReady,
  type CloudProviderId,
} from "./src/cloud-presets";
import { matchSlashCommands, type SlashCommand } from "./src/commands";
import { Composer } from "./src/components/Composer";
import type { SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList } from "./src/components/MessageList";
import { MobileRemoteHub } from "./src/components/MobileRemoteHub";
import { PairLinkModal } from "./src/components/PairLinkModal";
import { ModalHost } from "./src/components/ModalHost";
import { RemoteModelSheet } from "./src/components/RemoteModelSheet";
import { withOpenThread } from "./src/remote-sessions";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { SettingsHost } from "./src/components/SettingsHost";
import { Sidebar } from "./src/components/Sidebar";
import { SourcesDrawer } from "./src/components/SourcesDrawer";
import { TopBar } from "./src/components/TopBar";
import { WelcomeStage } from "./src/components/WelcomeStage";
import { ApprovalCard } from "./src/components/task/ApprovalCard";
import { QuestionCard } from "./src/components/task/QuestionCard";
import { TaskWorkbench, type TaskComposerOptions } from "./src/components/task/TaskWorkbench";
import { WorkspacePanel } from "./src/components/WorkspacePanel";
import { createEngineActions } from "./src/controllers/engine-actions";
import { registerAppLifecycle } from "./src/controllers/lifecycle-controller";
import { createModalQueues } from "./src/controllers/modal-queues";
import { createRemoteBridgeController } from "./src/controllers/remote-bridge";
import {
  deleteSessionsWithUndo,
  DELETE_UNDO_MS,
  finishPendingDeletes,
  keepDeletedSession,
  clearWorkspace,
  forkSessionAtMessage,
  handleDroppedFileUris,
} from "./src/controllers/session-actions";
import { registerGlobalKeymap } from "./src/controllers/shortcuts";
import { dispatchSlashCommand } from "./src/controllers/slash-actions";
import { createTurnController, type QueuedPrompt } from "./src/controllers/turn-controller";
import { createVoiceController } from "./src/controllers/voice-controller";
import { registerDesktopBridge } from "./src/desktop-bridge";
import { hapticImpact, hapticNotification, hapticSelection } from "./src/mobile-haptics";
import {
  formatDisplayRemoteHost,
  selectRemoteDesktopModel,
  setRemoteDesktopAutoRoute,
  setRemoteDesktopPermission,
  setRemoteDesktopTurnOptions,
} from "./src/remote-client";
import { tr } from "./src/i18n";
import {
  pasteClipboardImage,
  pickLocalImages,
} from "./src/images";
import { saveCloudApiKeySecure } from "./src/keychain";
import {
  detectPlatform,
  isDesktopPlatform,
  isMobilePlatform,
  isWebPlatform,
  quickAskShortcutLabel,
} from "./src/platform";
import {
  hydrateNotifications,
  inferNoticeCategory,
  onNotificationPress,
  pushAppNotification,
  unreadNotificationCount,
} from "./src/notifications";
import {
  compactSession,
  mountFileFromPath,
  pickLocalDocuments,
} from "./src/rag";
import {
  createAppStore,
  makeSession,
  nextId,
  openOrCreateEmptyThread,
} from "./src/store/useAppStore";
import { syncSystemBars } from "./src/system-bar";
import { applyThemePreference } from "./src/theme";
import type { ArtifactItem, ChatMessage, Session } from "./src/types";

const mainWindowOpen = signal<boolean>(true);
const composerFocusNonce = signal(0);
const focusComposer = () => composerFocusNonce.update((n) => n + 1);

function App() {
  const platform = detectPlatform();
  const desktop = isDesktopPlatform();
  const mobile = isMobilePlatform();
  const web = isWebPlatform();
  const shortcutLabel = quickAskShortcutLabel();

  const store = createAppStore(mobile);
  let lastActivityAt = Date.now();
  let idleUnloadedModelId: string | null = null;
  const activeSourcesPanel = signal<{
    msgId: string;
    sources: NonNullable<ChatMessage["sources"]>;
  } | null>(null);
  const lastSourcesSnapshot = signal<NonNullable<ChatMessage["sources"]>>([]);

  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  function showNotice(msg: string) {
    store.notice.set(msg);
    const trimmed = msg.trim();
    if (trimmed) {
      const cat = inferNoticeCategory(trimmed);
      if (cat !== "system") {
        pushAppNotification({
          category: cat,
          title: trimmed,
          sessionId: store.activeSessionId(),
        });
      }
    }
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (store.notice() === msg) store.notice.set("");
      noticeTimer = null;
    }, 3500);
  }

  const notificationsReady = signal(false);
  effect(() => {
    if (!notificationsReady() || !store.hydrated()) return;
    cleanup(
      onNotificationPress((sessionId) => {
        batch(() => {
          mainWindowOpen.set(true);
          store.drawerOpen.set(false);
          notificationsOpen.set(false);
          if (mobile) for (const overlay of phoneOverlays()) overlay.set(false);
          selectSession(sessionId);
        });
      }),
    );
  });

  effect(() => {
    void hydrateNotifications().then(() => notificationsReady.set(true));
    cleanup(() => {
      if (noticeTimer) {
        clearTimeout(noticeTimer);
        noticeTimer = null;
      }
    });
  });

  const {
    voiceRecording,
    voiceTranscribing,
    voiceElapsedSec,
    voiceLang,
    speakingMsgId,
    cycleVoiceLang,
    handleCancelVoice,
    handleFinishVoice,
    handleToggleVoiceDictation,
    handleToggleSpeak,
  } = createVoiceController({ desktop, store, focusComposer, showNotice });

  // Auto mode can only be turned on at the desktop itself
  const cycleRemotePermission = () => {
    const cfg = store.remoteDesktop();
    if (!cfg) return;
    const next = store.remotePermissionMode() === "ask" ? "readonly" : "ask";
    void setRemoteDesktopPermission(cfg, next)
      .then(() => {
        store.remotePermissionMode.set(next);
        showNotice(
          tr(store.locale(), "mobileHub.permissionSwitched", {
            mode: tr(
              store.locale(),
              next === "readonly" ? "mobileHub.permReadonly" : "mobileHub.permAsk",
            ),
          }),
        );
      })
      .catch((err) => showNotice(err instanceof Error ? err.message : String(err)));
  };

  const remoteBridge = createRemoteBridgeController({ store, showNotice });
  const notificationsOpen = signal(false);
  const computerPageOpen = signal(false);
  const settingsDetailOpen = signal(false);
  const mobileAutoExpandManualPair = signal(false);
  const remoteModelSheetOpen = signal(false);
  /** On a phone these cover the chat, so a request behind them is not seen. */
  const phoneOverlays = () => [
    computerPageOpen,
    notificationsOpen,
    remoteModelSheetOpen,
    remoteBridge.remoteScreenOpen,
    remoteBridge.deviceSwitcherOpen,
    store.searchOpen,
    store.sidebarOpen,
  ];

  // Android native system back-button stack (Modal -> Drawer -> Detail -> Page -> Exit)
  effect(() => {
    if (!mobile || !isMobileNative) return;
    const offBack = BackHandler.on("press", () => {
      const link = remoteBridge.pendingPairLink();
      if (link) {
        link.resolve(false);
        return true;
      }
      const pendingAppr = store.asksInPage() ? null : store.pendingApproval();
      if (pendingAppr) {
        pendingAppr.resolve({ decision: "deny" });
        return true;
      }
      const pendingAsk = store.asksInPage() ? null : store.pendingAskUser();
      if (pendingAsk) {
        pendingAsk.resolve("");
        return true;
      }
      const pendingWeb = store.pendingWebSetup();
      if (pendingWeb) {
        pendingWeb.resolve("local-only");
        return true;
      }
      if (remoteBridge.remoteScreenOpen()) {
        remoteBridge.remoteScreenOpen.set(false);
        return true;
      }
      if (activeSourcesPanel()) {
        activeSourcesPanel.set(null);
        return true;
      }
      if (remoteBridge.deviceSwitcherOpen()) {
        remoteBridge.deviceSwitcherOpen.set(false);
        return true;
      }
      if (remoteModelSheetOpen()) {
        remoteModelSheetOpen.set(false);
        return true;
      }
      if (notificationsOpen()) {
        notificationsOpen.set(false);
        return true;
      }
      if (store.searchOpen()) {
        store.searchOpen.set(false);
        return true;
      }
      if (store.compareModalPrompt()) {
        store.compareModalPrompt.set(null);
        return true;
      }
      if (store.sidebarOpen()) {
        store.sidebarOpen.set(false);
        return true;
      }
      if (store.drawerOpen() && settingsDetailOpen()) {
        settingsDetailOpen.set(false);
        return true;
      }
      if (store.drawerOpen()) {
        store.drawerOpen.set(false);
        return true;
      }
      if (computerPageOpen()) {
        computerPageOpen.set(false);
        return true;
      }
      return false;
    });
    cleanup(offBack);
  });

  function openDrawer(tab: SettingsTab) {
    if (mobile && isMobileNative) {
      if (tab === "network") {
        batch(() => {
          store.drawerOpen.set(false);
          computerPageOpen.set(true);
        });
        return;
      }
      batch(() => {
        store.drawerTab.set(tab);
        settingsDetailOpen.set(tab !== "general" && !paired());
        store.drawerOpen.set(true);
      });
      return;
    }
    batch(() => {
      store.drawerTab.set(tab);
      store.drawerOpen.set(true);
    });
  }

  /** For the settings button and its shortcut: a second press closes the page again. */
  function toggleDrawer(tab: SettingsTab) {
    if (store.drawerOpen() && store.drawerTab() === tab) store.drawerOpen.set(false);
    else openDrawer(tab);
  }

  function reportRemoteError(err: unknown) {
    // The setting shown was only a guess, so ask for the real one again
    store.remoteStateStale.set(true);
    showNotice(err instanceof Error ? err.message : String(err));
  }

  function updateSession(id: string, fn: (s: Session) => Session) {
    store.sessions.set(
      store.sessions().map((s) => {
        if (s.id !== id) return s;
        const next = fn(s);
        // Phones keep what they read until this moves, so every change to the messages moves it
        const isStale =
          s.messagesLoaded !== false &&
          next.messages !== s.messages &&
          next.updatedAt === s.updatedAt;
        return isStale ? { ...next, updatedAt: Date.now() } : next;
      }),
    );
  }

  const {
    requestToolApproval,
    requestAskUser,
    requestWebSetup,
    clearSessionApprovals,
    cancelPendingPrompts,
  } = createModalQueues(store);

  /** Where another device is connected: its own page on a phone, the settings elsewhere. */
  function openConnectPage() {
    if (mobile && isMobileNative) computerPageOpen.set(true);
    else openDrawer("network");
  }

  function deleteSessions(ids: string[]) {
    const title = store.sessions().find((s) => s.id === ids[0])?.title ?? "";
    const bringBack = deleteSessionsWithUndo(store, ids);
    // Aborting comes second: what the answer had so far is kept first
    const queueAgain = turns.discardSessions(ids);
    for (const id of ids) clearSessionApprovals(id);
    const offer = {
      text:
        ids.length === 1
          ? tr(store.locale(), "notices.deletedThread", { title })
          : tr(store.locale(), "notices.deletedThreads", { count: ids.length }),
      undo: () => {
        store.undoOffer.set(null);
        bringBack();
        queueAgain();
      },
    };
    store.undoOffer.set(offer);
    setTimeout(() => {
      if (store.undoOffer() === offer) store.undoOffer.set(null);
    }, DELETE_UNDO_MS);
  }

  const actions = createEngineActions({
    desktop,
    store,
    showNotice,
    onActivity: () => {
      lastActivityAt = Date.now();
    },
    onSendPrompt: (text) => void sendPrompt(text),
    onRemoteCommand: (cmd) => {
      if (cmd.type === "prompt") {
        const { sessionId } = cmd;
        if (sessionId) keepDeletedSession(sessionId);
        if (sessionId && !store.sessions().some((s) => s.id === sessionId)) {
          store.sessions.update((list) => [
            { ...makeSession(store.t().newThread), id: sessionId },
            ...list,
          ]);
        }
        if (sessionId) store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
        void sendPrompt(cmd.text, cmd.sessionId, []);
      } else if (cmd.type === "approval") {
        const pending = store.pendingApproval();
        if (pending?.id === cmd.approvalId) {
          pending.resolve({ decision: cmd.decision, feedback: cmd.feedback });
        }
      } else if (cmd.type === "answer") {
        const pending = store.pendingAskUser();
        if (pending?.id === cmd.questionId) pending.resolve(cmd.text);
      } else if (cmd.type === "abort") {
        if (!cmd.sessionId || cmd.sessionId === store.generatingSessionId()) abortActiveTurn();
      } else if (cmd.type === "load_session") {
        store.remoteThreadIds.update((ids) => withOpenThread(ids, cmd.sessionId));
        void turns.ensureMessagesLoaded(cmd.sessionId);
      } else if (cmd.type === "set_permission") {
        setPermissionMode(cmd.mode);
      } else if (cmd.type === "set_auto_route") {
        store.autoRoute.set(cmd.enabled);
      } else if (cmd.type === "set_turn_options") {
        if (typeof cmd.webSearchEnabled === "boolean") {
          store.webSearchEnabled.set(cmd.webSearchEnabled);
        }
        if (typeof cmd.enableThinking === "boolean") {
          store.enableThinking.set(cmd.enableThinking);
        }
      } else if (cmd.type === "select_model") {
        store.autoRoute.set(false);
        if (cmd.modelId.startsWith("local:")) {
          const targetId = cmd.modelId.slice("local:".length);
          const spec = store.allModels().find((m) => m.id === targetId);
          if (spec) {
            store.routeTarget.set("local");
            void actions.handleStartModel(spec);
          }
        } else if (cmd.modelId.startsWith("cloud:")) {
          const rest = cmd.modelId.slice("cloud:".length);
          const idx = rest.indexOf(":");
          if (idx > 0) {
            const provId = rest.slice(0, idx) as CloudProviderId;
            const modelName = rest.slice(idx + 1);
            if (modelName) activateCloudModel(provId, modelName);
          }
        }
      } else if (cmd.type === "add_memory") {
        store.memories.update((list) => {
          if (list.some((m) => m.id === cmd.id || m.content.trim().toLowerCase() === cmd.content.trim().toLowerCase())) {
            return list;
          }
          return [
            {
              id: cmd.id,
              content: cmd.content,
              enabled: true,
              createdAt: cmd.createdAt,
              scope: cmd.scope,
            },
            ...list,
          ].slice(0, 200);
        });
      }
    },
  });

  function executeSlashCommand(cmd: SlashCommand, trailingText = "", queued?: QueuedPrompt) {
    dispatchSlashCommand(cmd, trailingText, {
      store,
      sessionId: queued?.sessionId ?? store.activeSession().id,
      workspaceDir: queued?.workspaceDir ?? store.workspaceDir(),
      fromComposer: !queued,
      updateSession,
      sendPrompt: (text) =>
        void sendPrompt(text, queued?.sessionId, queued?.images, queued?.workspaceDir),
      openDrawer,
      exportSession: (id) => void actions.handleExportSession(id),
      stopEngine: actions.handleStopEngine,
      openCompare: (prompt) => store.compareModalPrompt.set(prompt),
      toggleVoice: () => void handleToggleVoiceDictation(),
      showNotice,
    });
  }

  const turns = createTurnController({
    desktop,
    store,
    updateSession,
    openDrawer,
    showNotice,
    executeSlashCommand,
    requestToolApproval,
    requestAskUser,
    requestWebSetup,
    cancelPendingPrompts,
    onToggleChromeMcp: () => actions.handleToggleChromeMcp(),
    onRefreshModelsAndGgufs: () => actions.refreshModelsAndGgufs(),
    onStartModel: (m) => actions.handleStartModel(m),
    onNotifyIfBackground: actions.notifyIfBackground,
    onActivity: () => {
      lastActivityAt = Date.now();
    },
    consumeIdleUnloadedModelId: () => {
      const id = idleUnloadedModelId;
      idleUnloadedModelId = null;
      return id;
    },
  });
  const { sendPrompt, handleRegenerate, handleSwitchVersion, abortActiveTurn } = turns;

  const { saveNow } = registerAppLifecycle({
    desktop,
    store,
    mainWindowOpen: () => mainWindowOpen(),
    getLastActivityAt: () => lastActivityAt,
    setIdleUnloadedModelId: (id) => {
      idleUnloadedModelId = id;
    },
    waitingEntries: turns.waitingEntries,
    showNotice,
    isShowingThread: (id) =>
      lifecycle() === "active" &&
      !(mobile && phoneOverlays().some((overlay) => overlay())) &&
      !store.drawerOpen() &&
      store.activeSession().id === id,
    refreshWorkspaceFiles: (dir) => actions.refreshWorkspaceFiles(dir),
    refreshHealth: () => actions.refreshHealth(),
    refreshModelsAndGgufs: () => actions.refreshModelsAndGgufs(),
    loadMcpRegistry: () => actions.handleLoadMcpRegistry(),
    startModel: async (m) => {
      await actions.handleStartModel(m);
    },
    autoStartGateway: async () => {
      await actions.autoStartGateway();
    },
    stopEngine: () => actions.handleStopEngine(),
    sendPrompt: (text, sessionId) => void sendPrompt(text, sessionId, []),
    onPairDeepLink: (raw) => void remoteBridge.pairDesktopFromDeepLink(raw),
  });

  // Native macOS Menu Bar, Tray, and Quit Mode
  effect(() => {
    if (!desktop) return;
    const runningSpec = store.allModels().find((m) => m.id === store.runningModelId()) ?? null;
    syncSystemBars({
      locale: store.locale(),
      themePref: store.themePref(),
      shortcutLabel,
      runningModelName: runningSpec ? runningSpec.name : null,
      isGenerating: store.isGenerating(),
      enableThinking: store.enableThinking(),
      autoRoute: store.autoRoute(),
      localRag: store.localRag(),
      ecoMode: store.ecoMode(),
      gatewayRunning: store.gatewayRunning(),
      onNewThread: () => {
        openOrCreateEmptyThread(store);
        focusComposer();
      },
      onExportMarkdown: () => void actions.handleExportSession(),
      onOpenQuickAsk: () => store.quickAskOpen.set(true),
      onToggleSidebar: () => store.sidebarOpen.update((v) => !v),
      onOpenModels: () => openDrawer("models"),
      onOpenEngine: () => openDrawer("general"),
      onSetTheme: (pref) => {
        store.themePref.set(pref);
        applyThemePreference(pref);
      },
      onSetLocale: (loc) => store.locale.set(loc),
      onToggleThinking: () => store.enableThinking.update((v) => !v),
      onToggleAutoRoute: () => store.autoRoute.update((v) => !v),
      onToggleLocalRag: () => store.localRag.update((v) => !v),
      onToggleEcoMode: () => store.ecoMode.update((v) => !v),
      onSaveKv: () => {
        void saveKvSlot(store.baseUrl(), "stoa-slot.bin").then((ok) =>
          showNotice(tr(store.locale(), ok ? "a11y.kvSaved" : "a11y.kvSaveFailed")),
        );
      },
      onLoadKv: () => {
        void restoreKvSlot(store.baseUrl(), "stoa-slot.bin").then((ok) =>
          showNotice(tr(store.locale(), ok ? "a11y.kvRestored" : "a11y.kvRestoreFailed")),
        );
      },
      onToggleGateway: () => void actions.handleToggleGateway(),
      onStopEngine: actions.handleStopEngine,
      onCheckUpdates: () => {
        void checkAndDownloadOta({
          locale: store.locale(),
          desktop,
          quiet: false,
          onNotice: showNotice,
        });
      },
    });
  });

  // Background quiet OTA .nshpkg check (Desktop + Mobile, 4s after launch)
  effect(() => {
    if (web || !store.hydrated()) return;
    const timer = setTimeout(() => {
      void checkAndDownloadOta({
        locale: store.locale(),
        desktop,
        quiet: true,
        onNotice: showNotice,
      });
    }, 4000);
    cleanup(() => clearTimeout(timer));
  });

  effect(() => {
    if (!desktop) return;
    try {
      Application.setQuitMode(store.backgroundMode() ? "explicit" : "platform");
    } catch {
      // headless test runner
    }
  });

  // Native NSH keymap bindings (work reliably even when a native <Input> has focus)
  effect(() => {
    const dispose = registerGlobalKeymap({
      store,
      openDrawer: toggleDrawer,
      chooseWorkspaceDir: () => void actions.handleChooseWorkspaceDir(),
      focusComposer,
      deleteActiveSession: () => deleteSessions([store.activeSession().id]),
      showNotice,
      abortGeneration: () => abortActiveTurn(),
      dismissNotifications: () => {
        if (!notificationsOpen()) return false;
        notificationsOpen.set(false);
        return true;
      },
      dismissRemoteScreen: () => {
        if (!remoteBridge.remoteScreenOpen()) return false;
        remoteBridge.remoteScreenOpen.set(false);
        return true;
      },
      dismissDeviceSwitcher: () => {
        if (!remoteBridge.deviceSwitcherOpen()) return false;
        remoteBridge.deviceSwitcherOpen.set(false);
        return true;
      },
      dismissSourcesDrawer: () => {
        if (!activeSourcesPanel()) return false;
        activeSourcesPanel.set(null);
        return true;
      },
    });
    cleanup(dispose);
  });

  // OS Event Bridge (reopen, global shortcut, stoa://, Finder files, clean shutdown)
  effect(() => {
    if (!desktop) return;
    const dispose = registerDesktopBridge({
      onReopen: () => {
        mainWindowOpen.set(true);
        Window.get("main")?.focus();
        if (idleUnloadedModelId && store.autoStartModel() && !store.runningModelId()) {
          const spec = store.allModels().find((m) => m.id === idleUnloadedModelId);
          idleUnloadedModelId = null;
          if (spec) {
            void actions.handleStartModel(spec).then(() => {
              void restoreKvSlot(store.baseUrl(), `stoa-${spec.id}.bin`).catch(() => undefined);
            });
          }
        }
      },
      onQuit: async () => {
        await finishPendingDeletes();
        await saveNow();
      },
      onToggleQuickAsk: () => store.quickAskOpen.update((v) => !v),
      onOpenQuickAsk: () => store.quickAskOpen.set(true),
      onNewThread: () => {
        openOrCreateEmptyThread(store);
        focusComposer();
      },
      // Security: prefill composer instead of auto-submitting untrusted deep-link queries
      onAskQuery: (query) => {
        store.draft.set(query);
        focusComposer();
      },
      onImportGguf: actions.handleImportLocalGgufPath,
      onMountFiles: (mounted) => {
        store.attachedDocs.update((list) => [...list, ...mounted]);
        showNotice(tr(store.locale(), "notices.mountedFiles", { count: mounted.length }));
      },
    });
    cleanup(dispose);
  });

  const contextPercent = store.contextPercent;

  const promptHistory = computed(() =>
    store
      .activeSession()
      .messages.filter((m) => m.role === "user" && m.content.trim().length > 0)
      .map((m) => m.content.trim())
      .reverse(),
  );

  const activeDeliverables = computed(() => {
    const seen = new Map<string, import("./src/types").DeliverableFile>();
    for (const m of store.activeSession().messages) {
      for (const d of m.deliverables ?? []) {
        seen.set(d.path, d);
      }
    }
    return Array.from(seen.values()).reverse();
  });

  const paired = () => mobile && store.remoteDesktop() !== null;
  const isActiveThreadRunning = () =>
    store.isGenerating() && store.generatingSessionId() === store.activeSession().id;
  const waitingThread = () =>
    paired() && Boolean(store.pendingApproval() ?? store.pendingAskUser())
      ? (store.sessions().find((s) => s.id === store.generatingSessionId()) ?? store.activeSession())
      : null;

  // Commands work on this device's own threads, models and files
  const slashMatches = computed(() =>
    paired() ? [] : matchSlashCommands(store.draft(), store.customSkills()),
  );

  const atMentionMatches = computed(() => {
    const m = store.draft().match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) return [] as Array<{ label: string; fullPath?: string; attached: boolean }>;
    const q = m[1].toLowerCase();
    const items: Array<{ label: string; fullPath?: string; attached: boolean }> = [];
    for (const d of store.attachedDocs()) {
      if (!q || d.name.toLowerCase().includes(q)) {
        items.push({ label: d.name, fullPath: d.path, attached: true });
      }
    }
    const dir = store.workspaceDir();
    if (dir) {
      for (const name of store.workspaceFiles()) {
        if (items.some((i) => i.label === name)) continue;
        if (!q || name.toLowerCase().includes(q)) {
          items.push({ label: name, fullPath: `${dir}/${name}`, attached: false });
        }
      }
    }
    return items.slice(0, 6);
  });

  function insertAtMention(item: { label: string; fullPath?: string; attached: boolean }) {
    store.draft.set(store.draft().replace(/(^|\s)@[^\s@]*$/, `$1@${item.label} `));
    if (!item.attached && item.fullPath) {
      void mountFileFromPath(item.fullPath).then((doc) => {
        if (doc) {
          store.attachedDocs.update((list) =>
            list.some((d) => d.name === doc.name) ? list : [...list, doc],
          );
          showNotice(tr(store.locale(), "notices.mountedFile", { name: doc.name }));
        }
      });
    }
  }

  function setPermissionMode(next: "ask" | "readonly" | "auto") {
    store.permissionMode.set(next);
    clearSessionApprovals();
    showNotice(
      tr(
        store.locale(),
        next === "ask"
          ? "notices.permAsk"
          : next === "readonly"
            ? "notices.permReadonly"
            : "notices.permAuto",
      ),
    );
  }

  function activateCloudModel(providerId: CloudProviderId, model: string, explicitBaseUrl?: string) {
    const prov = CLOUD_PROVIDERS.find((p) => p.id === providerId);
    if (!prov) return;
    const key = store.cloudProviderKeys()[providerId]?.trim() ?? "";
    const resolvedBaseUrl =
      explicitBaseUrl?.trim() || store.cloudProviderUrls()[providerId]?.trim() || prov.baseUrl;
    if (!key && !prov.isCustom && !prov.allowEmptyKey) {
      store.modelsSubTab.set("cloud");
      openDrawer("models");
      showNotice(tr(store.locale(), "notices.enterProviderKeyFirst", { provider: prov.label }));
      return;
    }
    batch(() => {
      store.cloudConfig.set({
        baseUrl: resolvedBaseUrl,
        apiKey: key,
        model,
      });
      store.routeTarget.set("cloud");
    });
    if (key) void saveCloudApiKeySecure(key);
    const label = store.locale() === "zh" && prov.labelZh ? prov.labelZh : prov.label;
    showNotice(`${label} · ${model}`);
  }

  /** A signed-in subscription that can answer at once, while nothing on this computer can. */
  const readyCli = () =>
    desktop && Object.keys(store.cachedModels()).every((id) => !store.cachedModels()[id])
      ? (store.readyClis()[0] ?? null)
      : null;

  const renderComposer = (popoverPlacement: "up" | "down" = "up", task?: TaskComposerOptions) => (
    <Composer
      t={store.t}
      locale={store.locale}
      desktop={desktop}
      popoverPlacement={popoverPlacement}
      draft={store.draft}
      onDraftChange={(v) => store.draft.set(v)}
      queuedPrompts={() => {
        if (task) return task.queuedPrompts();
        const here = store.activeSession().id;
        return paired()
          ? store.queuedPrompts().filter((_, i) => store.queuedSessionIds()[i] === here)
          : store.queuedPrompts();
      }}
      onSteerNow={() => {
        if (task) turns.steerNow(store.activeSession().id);
        else if (store.queuedPrompts().length > 0) abortActiveTurn();
      }}
      canSteerNow={() => !paired() && (!task || isActiveThreadRunning())}
      onClearQueue={
        paired()
          ? undefined
          : () => turns.clearQueue(task ? store.activeSession().id : undefined)
      }
      atMentionMatches={atMentionMatches}
      onInsertAtMention={insertAtMention}
      slashMatches={slashMatches}
      onExecuteSlash={executeSlashCommand}
      modelMenuOpen={store.modelMenuOpen}
      onToggleModelMenu={() => store.modelMenuOpen.update((v) => !v)}
      onCloseModelMenu={() => store.modelMenuOpen.set(false)}
      plusMenuOpen={store.plusMenuOpen}
      onTogglePlusMenu={() => store.plusMenuOpen.update((v) => !v)}
      onClosePlusMenu={() => store.plusMenuOpen.set(false)}
      permMenuOpen={store.permMenuOpen}
      onTogglePermMenu={() => store.permMenuOpen.update((v) => !v)}
      onClosePermMenu={() => store.permMenuOpen.set(false)}
      allModels={store.allModels}
      routeTarget={store.routeTarget}
      runningModelId={store.runningModelId}
      cachedModels={store.cachedModels}
      cloudConfig={store.cloudConfig}
      cloudProviderKeys={store.cloudProviderKeys}
      cloudProviderUrls={store.cloudProviderUrls}
      cloudProviderModels={store.cloudProviderModels}
      status={store.status}
      currentModelDisplay={store.currentModelDisplay}
      onSelectLocalModel={(m) => {
        if (!m.isCustom && store.engineBackend() !== "mlx" && !store.cachedModels()[m.id]) {
          void actions.handleDownloadModel(m);
          return;
        }
        store.autoRoute.set(false);
        const isRun = store.routeTarget() === "local" && store.runningModelId() === m.id;
        store.routeTarget.set("local");
        if (!isRun) void actions.handleStartModel(m);
      }}
      onActivateCloudModel={(providerId, model) => {
        store.autoRoute.set(false);
        activateCloudModel(providerId, model);
      }}
      onOpenModels={() => {
        store.modelsSubTab.set("local");
        openDrawer("models");
      }}
      onOpenCloudSetup={() => {
        store.modelsSubTab.set("cloud");
        openDrawer("models");
      }}
      workspaceDir={store.workspaceDir}
      workspaceFiles={store.workspaceFiles}
      onChooseWorkspaceDir={() => void actions.handleChooseWorkspaceDir()}
      onClearWorkspaceDir={() => {
        clearWorkspace(store);
      }}
      permissionMode={store.permissionMode}
      onSetPermissionMode={setPermissionMode}
      attachedDocs={store.attachedDocs}
      onPickDocs={() => {
        void pickLocalDocuments().then((picked) => {
          if (picked.length > 0) {
            store.attachedDocs.update((list) => [...list, ...picked]);
            showNotice(tr(store.locale(), "notices.mountedFiles", { count: picked.length }));
          }
        });
      }}
      onRemoveDoc={(id) =>
        store.attachedDocs.update((list) => list.filter((d) => d.id !== id))
      }
      pendingImages={store.pendingImages}
      onPickImages={() => {
        void pickLocalImages().then((picked) => {
          if (picked.length > 0) store.pendingImages.update((list) => [...list, ...picked]);
        });
      }}
      onPasteImage={() => {
        void pasteClipboardImage().then((img) => {
          if (img) store.pendingImages.update((list) => [...list, img]);
          else showNotice(tr(store.locale(), "notices.noClipboardImage"));
        });
      }}
      onRemoveImage={(id) =>
        store.pendingImages.update((list) => list.filter((i) => i.id !== id))
      }
      webSearchEnabled={() =>
        mobile && store.remoteConnected() ? store.remoteWebSearchEnabled() : store.webSearchEnabled()
      }
      onToggleWebSearch={() => {
        if (mobile && store.remoteConnected()) {
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          const next = !store.remoteWebSearchEnabled();
          store.remoteWebSearchEnabled.set(next);
          void setRemoteDesktopTurnOptions(cfg, { webSearchEnabled: next }).catch((err) => {
            store.remoteWebSearchEnabled.set(!next);
            reportRemoteError(err);
          });
          return;
        }
        store.webSearchEnabled.update((v) => !v);
      }}
      enableThinking={() =>
        mobile && store.remoteConnected() ? store.remoteEnableThinking() : store.enableThinking()
      }
      onToggleThinking={() => {
        if (mobile && store.remoteConnected()) {
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          const next = !store.remoteEnableThinking();
          store.remoteEnableThinking.set(next);
          void setRemoteDesktopTurnOptions(cfg, { enableThinking: next }).catch((err) => {
            store.remoteEnableThinking.set(!next);
            reportRemoteError(err);
          });
          return;
        }
        store.enableThinking.update((v) => !v);
      }}
      temperature={store.temperature}
      onCycleTemperature={() => {
        const order = [0.2, 0.7, 1.0];
        const cur = store.temperature();
        const next = order.find((v) => v > cur + 0.05) ?? order[0];
        store.temperature.set(next);
      }}
      maxTokens={store.maxTokens}
      onCycleMaxTokens={() => {
        const order = [0, 2048, 4096, 8192];
        const idx = order.indexOf(store.maxTokens());
        const next = order[(idx + 1) % order.length];
        store.maxTokens.set(next);
      }}
      isGenerating={() => (task || paired() ? isActiveThreadRunning() : store.isGenerating())}
      canSend={store.canSend}
      showDisclaimer={() => !task && !store.isEmptyThread()}
      focusNonce={composerFocusNonce}
      startingModelId={store.busyModelId}
      contextPercent={contextPercent}
      onCompactContext={() => {
        const s = store.activeSession();
        const shorter = compactSession(s) !== s;
        if (shorter) updateSession(s.id, compactSession);
        showNotice(tr(store.locale(), shorter ? "notices.contextCompacted" : "notices.nothingToCompact"));
      }}
      promptHistory={promptHistory}
      isVoiceRecording={voiceRecording}
      isVoiceTranscribing={voiceTranscribing}
      voiceElapsedSec={voiceElapsedSec}
      voiceLang={voiceLang}
      onCycleVoiceLang={cycleVoiceLang}
      onCancelVoice={() => void handleCancelVoice()}
      onFinishVoice={() => void handleFinishVoice()}
      onToggleVoice={() => void handleToggleVoiceDictation()}
      onOpenWorkspacePanel={() => {
        store.rightDockTab.set(activeDeliverables().length > 0 ? "changes" : "files");
        store.workspacePanelOpen.set(true);
      }}
      autoRoute={store.autoRoute}
      onToggleAutoRoute={() => {
        const next = !store.autoRoute();
        store.autoRoute.set(next);
        showNotice(
          tr(
            store.locale(),
            next ? "mobileHub.autoRouteEnabledNotice" : "mobileHub.autoRouteDisabledNotice",
          ),
        );
      }}
      isRemoteMode={paired}
      placeholder={task ? () => task.placeholder : undefined}
      hideWorkspace={task?.hideWorkspace}
      taskControls={task?.controls}
      onSend={() => {
        hapticImpact("light");
        if (task) task.onSend();
        else void sendPrompt();
      }}
      onStop={() => abortActiveTurn()}
    />
  );

  const renderPhoneAsk = () => (
    <If when={waitingThread() !== null}>
      <View class="pb-2">
        <If
          when={waitingThread()?.id === store.activeSession().id}
          else={
            <View
              role="button"
              class="px-4 h-11 rounded-xl bg-amber-500/10 flex-row items-center gap-3 active:opacity-85"
              onPress={() => {
                const s = waitingThread();
                if (s) selectSession(s.id);
              }}
            >
              <Text class="flex-1 min-w-0 text-sm text-foreground" style={{ numberOfLines: 1 }}>
                {tr(store.locale(), "task.waitingElsewhere", { title: waitingThread()?.title ?? "" })}
              </Text>
              <Icon name="chevron-right" size={14} tone="foreground" />
            </View>
          }
        >
          <If
            when={store.pendingApproval() !== null}
            else={<QuestionCard locale={store.locale} pending={store.pendingAskUser} />}
          >
            <ApprovalCard
              locale={store.locale}
              pending={store.pendingApproval}
              covered={() => true}
            />
          </If>
        </If>
      </View>
    </If>
  );

  const renderScheduledPage = () => (
    <ScheduledPage
      locale={store.locale}
      tasks={store.scheduledTasks}
      onAddTask={(title, prompt, intervalMins) => {
        store.scheduledTasks.update((list) => [
          { id: nextId("task"), title, prompt, intervalMins, enabled: true },
          ...list,
        ]);
        showNotice(tr(store.locale(), "notices.addedTask", { title }));
      }}
      onToggleTask={(id) =>
        store.scheduledTasks.update((list) =>
          list.map((tk) => (
            tk.id === id
              ? // A time of day that passed while it was off is not a missed run
                { ...tk, enabled: !tk.enabled, createdAt: tk.enabled ? tk.createdAt : Date.now() }
              : tk)),
        )
      }
      onRunTaskNow={(tk) => {
        store.scheduledTasks.update((list) =>
          list.map((item) =>
            item.id === tk.id ? { ...item, lastRunAt: Date.now() } : item,
          ),
        );
        const s = {
          ...makeSession(tk.title),
          workspaceDir: tk.workspaceDir,
        };
        store.sessions.set([s, ...store.sessions()]);
        store.activeSessionId.set(s.id);
        store.mainView.set("chat");
        void sendPrompt(tk.prompt, s.id, []);
      }}
      onDeleteTask={(id) =>
        store.scheduledTasks.update((list) => list.filter((tk) => tk.id !== id))
      }
      onBackToChat={store.taskUi() ? undefined : () => store.mainView.set("chat")}
    />
  );

  const openArtifact = (art: ArtifactItem) => {
    store.activeArtifact.set(art);
    store.rightDockTab.set("artifact");
    store.workspacePanelOpen.set(true);
  };
  const openWorkspaceFile = (filePath: string, line?: number) => {
    store.jumpToFile.set({ path: filePath, line });
    store.rightDockTab.set("files");
    store.workspacePanelOpen.set(true);
  };
  const quoteReply = (rawText: string) => {
    const clean = rawText.replace(/\s+/g, " ").trim().slice(0, 220);
    if (!clean) return;
    const quote = `> ${clean}${rawText.trim().length > 220 ? "…" : ""}\n\n`;
    store.draft.set(store.draft() ? `${quote}${store.draft()}` : quote);
    focusComposer();
  };
  const enableWebAndRetry = (prompt: string) => {
    store.webSearchEnabled.set(true);
    void sendPrompt(prompt);
  };
  const toggleSources = (msgId: string, sources: NonNullable<ChatMessage["sources"]>) => {
    if (activeSourcesPanel()?.msgId === msgId) {
      activeSourcesPanel.set(null);
      return;
    }
    store.workspacePanelOpen.set(false);
    lastSourcesSnapshot.set(sources);
    activeSourcesPanel.set({ msgId, sources });
  };
  const toggleWorkspacePanel = () => {
    const opening = !store.workspacePanelOpen();
    if (opening && activeDeliverables().length > 0 && store.rightDockTab() === "files") {
      store.rightDockTab.set("changes");
    }
    store.workspacePanelOpen.set(opening);
  };
  const selectSession = (id: string) => {
    batch(() => {
      computerPageOpen.set(false);
      if (mobile) store.sidebarOpen.set(false);
      activeSourcesPanel.set(null);
      store.activeSessionId.set(id);
      store.mainView.set("chat");
    });
    if (store.sessions().find((s) => s.id === id)?.unread) {
      updateSession(id, (s) => ({ ...s, unread: false }));
    }
  };
  const startNewItem = () => {
    batch(() => {
      activeSourcesPanel.set(null);
      openOrCreateEmptyThread(store);
    });
    focusComposer();
  };

  return (
    <View
      class="flex-1 flex-row bg-background relative"
      onFileDragEnter={() => store.isFileDragOver.set(true)}
      onFileDragLeave={() => store.isFileDragOver.set(false)}
      onFileDrop={(e) => {
        store.isFileDragOver.set(false);
        void handleDroppedFileUris({
          uris: e.uris ?? [],
          store,
          onImportGguf: actions.handleImportLocalGgufPath,
          showNotice,
        });
      }}
    >
      <If when={mobile && store.sidebarOpen()}>
        <View
          role="button"
          accessibilityLabel={tr(store.locale(), "a11y.closeSidebar")}
          class="absolute inset-0 z-20"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
          onPress={() => store.sidebarOpen.set(false)}
        />
      </If>
      <If when={store.taskUi()}>
        <TaskWorkbench
          store={store}
          turnActions={{
            onRegenerate: (id) => void handleRegenerate(id),
            onEditAndBranch: actions.handleEditAndBranch,
            onFork: (id) => forkSessionAtMessage(store, id, showNotice),
            onQuote: quoteReply,
            onSwitchVersion: handleSwitchVersion,
            onToggleSpeak: handleToggleSpeak,
            onContinue: () => void sendPrompt(tr(store.locale(), "chatExtra.continuePrompt")),
            onEnableWebAndRetry: enableWebAndRetry,
            onOpenArtifact: openArtifact,
            onOpenFile: openWorkspaceFile,
            onToggleSources: toggleSources,
            onNotice: showNotice,
          }}
          speakingMsgId={speakingMsgId}
          notificationsOpen={notificationsOpen}
          renderComposer={renderComposer}
          scheduledPage={renderScheduledPage}
          onNew={startNewItem}
          onSelect={selectSession}
          onSend={() => void sendPrompt()}
          onDelete={(id) => deleteSessions([id])}
          onExport={(id) => void actions.handleExportSession(id)}
          onUpdateSession={updateSession}
          onSetPermissionMode={setPermissionMode}
          onOpenModels={() => openDrawer("models")}
          onOpenSettings={() => toggleDrawer("general")}
          onToggleFiles={toggleWorkspacePanel}
          onNotice={showNotice}
        />
      </If>
      <If when={!store.taskUi()}>
      <View
        class={`overflow-hidden flex-row transition-all duration-200 ease-out ${
          mobile
            ? store.sidebarOpen()
              ? "absolute top-0 bottom-0 left-0 z-30 w-80 opacity-100 shadow-2xl"
              : "w-0 opacity-0"
            : store.sidebarOpen()
              ? "w-60 opacity-100"
              : "w-0 opacity-0"
        }`}
        onPanEnd={
          mobile
            ? (e) => {
                if (
                  !e.cancelled &&
                  store.sidebarOpen() &&
                  e.translation.x < -56 &&
                  Math.abs(e.translation.x) > Math.abs(e.translation.y) * 1.4
                ) {
                  hapticSelection();
                  store.sidebarOpen.set(false);
                }
              }
            : undefined
        }
      >
        <Sidebar
          t={store.t}
          locale={store.locale}
          sessions={store.sessions}
          activeSessionId={store.activeSessionId}
          generatingSessionId={store.generatingSessionId}
          readOnly={() => paired() && store.localThreadsStash() !== null}
          pendingApproval={() => Boolean(store.pendingApproval() ?? store.pendingAskUser())}
          remoteDeviceName={() => store.remoteDesktop()?.name ?? null}
          remoteConnected={store.remoteConnected}
          onOpenComputer={mobile ? () => { store.sidebarOpen.set(false); openDrawer("network"); } : undefined}
          unreadNotifications={unreadNotificationCount}
          onOpenNotifications={mobile ? () => { store.sidebarOpen.set(false); notificationsOpen.set(true); } : undefined}
          onOpenSearch={() => {
            batch(() => {
              if (mobile) store.sidebarOpen.set(false);
              store.searchOpen.set(true);
            });
          }}
          onNewThread={() => {
            batch(() => {
              if (mobile) store.sidebarOpen.set(false);
              activeSourcesPanel.set(null);
              openOrCreateEmptyThread(store);
            });
            focusComposer();
          }}
          onSelectSession={selectSession}
          onDeleteSession={(id) => deleteSessions([id])}
          onBatchDeleteSessions={deleteSessions}
          onRenameSession={(id, title) =>
            updateSession(id, (s) => ({ ...s, title, updatedAt: Date.now() }))
          }
          onTogglePinSession={(id) =>
            updateSession(id, (s) => ({ ...s, pinned: !s.pinned }))
          }
          onExportSession={(id) => void actions.handleExportSession(id)}
          mainView={store.mainView}
          scheduledCount={() => store.scheduledTasks().filter((tk) => tk.enabled).length}
          onOpenScheduled={() => {
            if (mobile) store.sidebarOpen.set(false);
            activeSourcesPanel.set(null);
            store.mainView.set(store.mainView() === "scheduled" ? "chat" : "scheduled");
          }}
          onOpenSettings={() => {
            if (mobile) store.sidebarOpen.set(false);
            openDrawer("general");
          }}
        />
      </View>

      {/* Main Column */}
      <View
        class="flex-1 flex-col min-w-0 bg-background relative"
        style={
          !desktop
            ? {
                paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom),
              }
            : undefined
        }
        onPanEnd={
          mobile
            ? (e) => {
                if (
                  !e.cancelled &&
                  !store.sidebarOpen() &&
                  e.origin.x < 56 &&
                  e.translation.x > 64 &&
                  Math.abs(e.translation.x) > Math.abs(e.translation.y) * 1.4
                ) {
                  hapticSelection();
                  store.sidebarOpen.set(true);
                }
              }
            : undefined
        }
      >
        <TopBar
          t={store.t}
          locale={store.locale}
          desktop={desktop}
          sidebarOpen={store.sidebarOpen}
          isEmptyThread={store.isEmptyThread}
          sessionTitle={() => store.activeSession().title}
          isGenerating={() => (paired() ? isActiveThreadRunning() : store.isGenerating())}
          isWaiting={() => waitingThread()?.id === store.activeSession().id}
          hasNews={() =>
            unreadNotificationCount() > 0 ||
            (waitingThread() !== null && waitingThread()?.id !== store.activeSession().id)
          }
          progressDots={store.progressDots}
          engineRssMb={store.engineRssMb}
          contextOccupancyLabel={store.contextOccupancyLabel}
          workspaceDir={store.workspaceDir}
          hasRightDockContent={() => Boolean(store.activeArtifact()) || activeDeliverables().length > 0}
          workspacePanelOpen={store.workspacePanelOpen}
          settingsActive={() => store.drawerOpen() && store.drawerTab() !== "models"}
          remoteDeviceName={() => store.remoteDesktop()?.name ?? null}
          remoteDeviceCount={() => store.remoteDevices().length}
          remoteConnected={store.remoteConnected}
          modelLabel={store.currentModelDisplay}
          isModelReady={() =>
            (store.routeTarget() === "local" && store.status().state === "online") ||
            (store.routeTarget() === "cloud" &&
              isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()))
          }
          onOpenModelMenu={() => {
            store.plusMenuOpen.set(false);
            store.permMenuOpen.set(false);
            store.modelMenuOpen.update((v) => !v);
          }}
          unreadNotifications={unreadNotificationCount}
          onOpenNotifications={() => notificationsOpen.update((v) => !v)}
          remoteModelLabel={() => {
            const name =
              store.remoteModelName() ||
              store.remoteAvailableModels().find((m) => m.active)?.label ||
              "";
            const auto = tr(store.locale(), "task.runsAuto");
            return !store.remoteAutoRoute() ? name : name ? `${auto} · ${name}` : auto;
          }}
          onOpenRemoteModels={() => remoteModelSheetOpen.set(true)}
          onOpenDeviceSwitcher={remoteBridge.openDeviceSwitcher}
          onOpenRemoteScreen={() => remoteBridge.remoteScreenOpen.set(true)}
          onToggleSidebar={() => store.sidebarOpen.update((v) => !v)}
          onOpenModels={() => {
            if (!desktop) store.modelsSubTab.set("cloud");
            openDrawer("models");
          }}
          onOpenNetwork={openConnectPage}
          onToggleWorkspacePanel={toggleWorkspacePanel}
          mainView={store.mainView}
          onNewThread={() => {
            activeSourcesPanel.set(null);
            openOrCreateEmptyThread(store);
            focusComposer();
          }}
          onExportMarkdown={() => void actions.handleExportSession()}
          onRenameSession={(title) =>
            updateSession(store.activeSession().id, (s) => ({
              ...s,
              title,
              updatedAt: Date.now(),
            }))
          }
          onOpenSettings={() => toggleDrawer("general")}
        />

        <If
          when={store.mainView() === "scheduled"}
          else={
            <If
              when={store.isEmptyThread()}
              else={
                <View class="flex-1 flex-col">
                  <MessageList
                    t={store.t}
                    locale={store.locale}
                    sessionId={store.activeSessionId}
                    messagesLoaded={() => store.activeSession().messagesLoaded !== false}
                    loadFailed={() => Boolean(store.activeSession().loadError)}
                    messages={() => store.activeSession().messages}
                    streamingOverlay={store.streamingOverlay}
                    isGenerating={() => (paired() ? isActiveThreadRunning() : store.isGenerating())}
                    readOnly={() => paired() && store.localThreadsStash() !== null}
                    progressDots={store.progressDots}
                    expandedThinking={store.expandedThinking}
                    onToggleThinkingCard={(id) =>
                      store.expandedThinking.update((prev) => ({ ...prev, [id]: !prev[id] }))
                    }
                    onEditAndBranch={actions.handleEditAndBranch}
                    onForkFromMessage={(id) => forkSessionAtMessage(store, id, showNotice)}
                    onQuoteReply={quoteReply}
                    onRegenerate={(id) => void handleRegenerate(id)}
                    onSwitchVersion={handleSwitchVersion}
                    onQuickPrompt={(p) => void sendPrompt(p)}
                    onEnableWebAndRetry={enableWebAndRetry}
                    onOpenArtifact={openArtifact}
                    onOpenWorkspaceFile={openWorkspaceFile}
                    onOpenDeliverables={() => {
                      store.rightDockTab.set("changes");
                      store.workspacePanelOpen.set(true);
                    }}
                    forkOriginCount={() => store.activeSession().forkOriginCount}
                    speakingMsgId={speakingMsgId}
                    onToggleSpeak={desktop ? handleToggleSpeak : undefined}
                    activeSourcesMsgId={() => activeSourcesPanel()?.msgId ?? null}
                    onToggleSources={toggleSources}
                    onCopied={showNotice}
                  />
                  <View class={desktop ? "px-6 pb-5 pt-2" : "px-3 pb-3 pt-2"}>
                    {renderPhoneAsk()}
                    {renderComposer("up")}
                  </View>
                </View>
              }
            >
              <View class="flex-1 flex-col">
                <WelcomeStage
                  t={store.t}
                  locale={store.locale}
                  desktop={desktop}
                  isReady={() =>
                    Boolean(mobile && store.remoteDesktop()) ||
                    (store.routeTarget() === "local" && store.status().state === "online") ||
                    (store.routeTarget() === "cloud" &&
                      isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()))
                  }
                  readinessLabel={() => {
                    const ready =
                      Boolean(mobile && store.remoteDesktop()) ||
                      (store.routeTarget() === "local" && store.status().state === "online") ||
                      (store.routeTarget() === "cloud" &&
                        isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()));
                    if (ready) {
                      const modeTag = store.routeTarget() === "cloud" ? "Cloud" : "Local";
                      return `${modeTag} · ${store.currentModelDisplay()}`;
                    }
                    const cli = readyCli();
                    if (cli) {
                      return tr(store.locale(), "notices.useSubscription", {
                        name: cli.label.replace(/ CLI\b.*$/, ""),
                      });
                    }
                    return tr(store.locale(), web ? "web.welcomeSetupKey" : "a11y.chooseModelOrCloud");
                  }}
                  onOpenModels={() => {
                    const cli = readyCli();
                    if (cli) {
                      store.autoRoute.set(false);
                      activateCloudModel(cli.providerId as CloudProviderId, cli.discoveredModels[0]);
                      return;
                    }
                    if (!desktop) store.modelsSubTab.set("cloud");
                    openDrawer("models");
                  }}
                  onOpenNetwork={openConnectPage}
                  onSelectStarter={(prompt) => {
                    if (prompt.endsWith("\n\n")) {
                      store.draft.set(prompt);
                      if (desktop) focusComposer();
                    } else {
                      void sendPrompt(prompt);
                    }
                  }}
                >
                  {desktop ? renderComposer("down") : undefined}
                </WelcomeStage>
                <If
                  when={
                    !desktop &&
                    (web ||
                      Boolean(mobile && store.remoteDesktop()) ||
                      (store.routeTarget() === "local" && store.status().state === "online") ||
                      (store.routeTarget() === "cloud" &&
                        isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls())))
                  }
                >
                  <View class="px-3 pb-3 pt-1.5">
                    {renderPhoneAsk()}
                    {renderComposer("up")}
                  </View>
                </If>
              </View>
            </If>
          }
        >
          {renderScheduledPage()}
        </If>
      </View>

      </If>

      {/* Full-Height Symmetrical Right Sources Column */}
      <SourcesDrawer
        open={() => Boolean(activeSourcesPanel()) && !store.workspacePanelOpen()}
        locale={store.locale}
        sources={() => activeSourcesPanel()?.sources ?? lastSourcesSnapshot()}
        onClose={() => activeSourcesPanel.set(null)}
      />

      {/* Right Workspace & Artifacts Dock */}
      <If when={desktop && store.workspacePanelOpen()}>
        <WorkspacePanel
          locale={store.locale}
          rootDir={store.workspaceDir}
          activeTab={store.rightDockTab}
          onSelectTab={(tab) => store.rightDockTab.set(tab)}
          artifact={store.activeArtifact}
          deliverables={activeDeliverables}
          jumpToFile={store.jumpToFile}
          onChooseFolder={() => void actions.handleChooseWorkspaceDir()}
          onInsertMention={(fileName, fullPath) => {
            store.draft.set(store.draft() ? `${store.draft()} @${fileName} ` : `@${fileName} `);
            void mountFileFromPath(fullPath).then((doc) => {
              if (doc) {
                store.attachedDocs.update((list) =>
                  list.some((d) => d.name === doc.name) ? list : [...list, doc],
                );
                showNotice(tr(store.locale(), "a11y.mountedRag", { name: doc.name }));
              }
            });
          }}
          onNotice={showNotice}
          onClose={() => store.workspacePanelOpen.set(false)}
        />
      </If>

      <If when={remoteBridge.pendingPairLink() !== null}>
        <PairLinkModal locale={store.locale} pending={remoteBridge.pendingPairLink} />
      </If>

      {/* The paired computer, a page over the conversation */}
      <If when={mobile && isMobileNative && computerPageOpen()}>
        <MobileRemoteHub
          onBack={() => computerPageOpen.set(false)}
          locale={store.locale}
          devices={store.remoteDevices}
          activeDevice={store.remoteDesktop}
          connected={store.remoteConnected}
          lastError={store.remoteLastError}
          waitingTitle={() => waitingThread()?.title ?? null}
          modelName={store.remoteModelName}
          autoRoute={store.remoteAutoRoute}
          workspaceDir={store.remoteWorkspaceDir}
          permissionMode={store.remotePermissionMode}
          onOpenModelPicker={() => remoteModelSheetOpen.set(true)}
          onCyclePermission={cycleRemotePermission}
          autoExpandManual={mobileAutoExpandManualPair}
          onConsumeAutoExpandManual={() => mobileAutoExpandManualPair.set(false)}
          onPairDesktop={(raw) => {
            if (remoteBridge.pairDesktopFromLink(raw)) {
              hapticNotification("success");
            }
          }}
          onPairByPin={async (host, pin) => {
            const ok = await remoteBridge.pairDesktopFromPin(host, pin);
            if (ok) hapticNotification("success");
            return ok;
          }}
          onRetryConnection={remoteBridge.retryRemoteConnection}
          onSelectDevice={remoteBridge.selectRemoteDevice}
          onUnpairDevice={remoteBridge.unpairDesktop}
          onOpenRemoteScreen={() => remoteBridge.remoteScreenOpen.set(true)}
          onShowWaiting={() => {
            const s = waitingThread();
            if (s) selectSession(s.id);
          }}
          onNotice={showNotice}
        />
      </If>

      {/* Settings: two columns on desktop and web, list then detail on phones */}
      <SettingsHost
          mobileDetailOpen={settingsDetailOpen}
          onSetMobileDetailOpen={(v) => settingsDetailOpen.set(v)}
          desktop={desktop}
          isMac={platform === "macos"}
          shortcutLabel={shortcutLabel}
          store={store}
          actions={actions}
          remoteBridge={remoteBridge}
          setPermissionMode={setPermissionMode}
          activateCloudModel={activateCloudModel}
          showNotice={showNotice}
        />

      <ModalHost
        desktop={desktop}
        store={store}
        remoteBridge={remoteBridge}
        notificationsOpen={notificationsOpen}
        setNotificationsOpen={(v) => notificationsOpen.set(v)}
        openDrawer={openDrawer}
        onSelectSession={selectSession}
        onHandOver={(text) => {
          const s = openOrCreateEmptyThread(store);
          void sendPrompt(text, s.id, []);
        }}
        focusComposer={focusComposer}
        updateSession={updateSession}
        showNotice={showNotice}
      />

      <RemoteModelSheet
        open={remoteModelSheetOpen}
        locale={store.locale}
        desktopName={() => store.remoteDesktop()?.name ?? "Desktop"}
        autoRoute={store.remoteAutoRoute}
        onSelectAuto={() => {
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          const before = store.remoteAutoRoute();
          store.remoteAutoRoute.set(true);
          void setRemoteDesktopAutoRoute(cfg, true).catch((err) => {
            store.remoteAutoRoute.set(before);
            reportRemoteError(err);
          });
        }}
        models={store.remoteAvailableModels}
        onSelectModel={(m) => {
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          const before = { name: store.remoteModelName(), auto: store.remoteAutoRoute() };
          store.remoteModelName.set(m.label);
          store.remoteAutoRoute.set(false);
          void selectRemoteDesktopModel(cfg, m.id).catch((err) => {
            store.remoteModelName.set(before.name);
            store.remoteAutoRoute.set(before.auto);
            reportRemoteError(err);
          });
        }}
        onClose={() => remoteModelSheetOpen.set(false)}
      />
    </View>
  );
}

mount(() =>
  isDesktopPlatform() ? (
    <Window
      id="main"
      open={mainWindowOpen()}
      onClosePress={() => {
        mainWindowOpen.set(false);
      }}
      title="Stoa — AI Workbench"
      titleBar={{ style: "hidden", height: 40 }}
      backdrop="sidebar"
      restoreBounds={true}
      defaultSize={{ width: 1120, height: 760 }}
      defaultPosition="center"
    >
      <App />
    </Window>
  ) : (
    <App />
  ),
);
