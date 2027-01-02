import { batch, cleanup, computed, effect, keyboardFrame, lifecycle, mount, safeArea, signal, Storage, Text, View, windowSize, type PressEvent } from "nsh";
import { Tooltip } from "nsh/base";
import { Application, FileDialog, Window } from "nsh/desktop";
import {
  AppSettings,
  isAvailable as isMobileNative,
} from "nsh/mobile";
import {
  applyDownloadedOta,
  checkAndDownloadOta,
  checkOtaIfStale,
  OTA_POLL_INTERVAL_MS,
  OTA_RESUME_MIN_INTERVAL_MS,
  otaState,
  registerBeforeOtaRestart,
} from "./src/ota-updater";
import { restoreKvSlot } from "./src/inference/client";
import { shutdownAllAcpClients } from "./src/acp-client";
import { stopLocalGatewayAndWait } from "./src/gateway";
import { stopManagedEngineAndWait } from "./src/inference/engine";
import { disconnectAllRegistryStdio } from "./src/mcp-registry";
import { disconnectChromeMcp } from "./src/mcp-stdio";
import { onSimulatorAiActivity } from "./src/simulator";
import { stopWarmWhisperServer } from "./src/voice";
import {
  CLOUD_PROVIDERS,
  isCloudConfigReady,
  type CloudProviderId,
} from "./src/inference/cloud-presets";
import { matchSlashCommands, type SlashCommand } from "./src/commands";
import { Composer } from "./src/components/Composer";
import type { SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList } from "./src/components/MessageList";
import { MobileRemoteHub } from "./src/components/MobileRemoteHub";
import { PairLinkModal } from "./src/components/PairLinkModal";
import { ModalHost } from "./src/components/ModalHost";
import { RemoteModelSheet } from "./src/components/RemoteModelSheet";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { SettingsHost } from "./src/components/SettingsHost";
import { Sidebar } from "./src/components/Sidebar";
import { SourcesDrawer } from "./src/components/SourcesDrawer";
import { ConnectionNote } from "./src/components/ConnectionNote";
import { TopBar } from "./src/components/TopBar";
import { WelcomeStage } from "./src/components/WelcomeStage";
import { ApprovalCard } from "./src/components/task/ApprovalCard";
import { QuestionCard } from "./src/components/task/QuestionCard";
import { HomeIntro } from "./src/components/task/HomeIntro";
import { Enter } from "./src/components/ui/Enter";
import { TaskWorkbench, type TaskComposerOptions } from "./src/components/task/TaskWorkbench";
import { StatusStrip } from "./src/components/task/StatusStrip";
import { SecondaryChatWindow } from "./src/components/task/SecondaryChatWindow";
import type { TurnActions } from "./src/components/task/TurnView";
import { WorkCopyBar } from "./src/components/task/WorkCopyBar";
import { TerminalSessions } from "./src/components/TerminalSessions";
import { WorkSheet } from "./src/components/WorkSheet";
import { suggestedMessage } from "./src/commit-request";
import { WorkspacePanel } from "./src/components/WorkspacePanel";
import { isActionMenuOpen, openActionMenu } from "./src/components/ui/ActionMenu";
import { desktopShellClass } from "./src/components/ui/glass";
import { trackAskCover } from "./src/controllers/ask-cover";
import { createComputerRequests } from "./src/controllers/computer-requests";
import { createEngineActions } from "./src/controllers/engine-actions";
import { registerAppLifecycle } from "./src/controllers/lifecycle-controller";
import { registerMobileBackHandler } from "./src/controllers/mobile-back-handler";
import { createModalQueues } from "./src/controllers/modal-queues";
import { createRemoteBridgeController } from "./src/controllers/remote-bridge";
import { createReplyActions } from "./src/controllers/reply-actions";
import { createTerminalSessions } from "./src/controllers/terminal-sessions";
import { dispatchRemoteCommand } from "./src/controllers/remote-command-handler";
import {
  deleteSessionsWithUndo,
  finishPendingDeletes,
  keepDeletedSession,
  clearWorkspace,
  forkSessionAtMessage,
  handleDroppedFileUris,
  offerUndo,
} from "./src/controllers/session-actions";
import { addTask, editTask, runTask } from "./src/controllers/scheduler";
import { formatMoment, nextRunAt } from "./src/schedule";
import { registerGlobalKeymap } from "./src/controllers/shortcuts";
import { dispatchSlashCommand } from "./src/controllers/slash-actions";
import {
  createTurnController,
  takeCachedRemoteQueuedImages,
  type QueuedPrompt,
} from "./src/controllers/turn-controller";
import { createVoiceController } from "./src/controllers/voice-controller";
import { createNewestResult } from "./src/controllers/newest-result";
import { createWorkSheet } from "./src/controllers/work-sheet";
import { detectedCliAgents, isInsideHome, type DetectedCliAgent } from "./src/cli-backend";
import { registerDesktopBridge } from "./src/desktop-bridge";
import {
  askComputer,
  formatDisplayRemoteHost,
  requestRemoteSession,
  requestRemoteWork,
  selectRemoteDesktopModel,
  sendRemoteRemoveQueued,
  sendRemoteSteerQueued,
  setRemoteDesktopAutoRoute,
  setRemoteDesktopPermission,
  setRemoteDesktopTurnOptions,
} from "./src/remote-client";
import { cliPermissionNote } from "./src/components/permission-text";
import { onWriteUndone } from "./src/harness/hitl";
import { withUndoneStep } from "./src/task-state";
import { tr } from "./src/i18n";
import { isScanningClis, registerFirstModel } from "./src/store/cli-status";
import {
  pasteClipboardImage,
  MAX_REMOTE_IMAGES,
  pickLocalImages,
  takeCameraPhoto,
} from "./src/images";
import {
  detectPlatform,
  isDesktopPlatform,
  isMobilePlatform,
  quickAskShortcutLabel,
  safeHomedir,
} from "./src/platform";
import {
  hydrateNotifications,
  inferNoticeCategory,
  markResultsRead,
  onNotificationPress,
  pushAppNotification,
  unreadNotificationCount,
} from "./src/notifications";
import { noticeDuration, type NoticeAction } from "./src/notice-duration";
import {
  compactSession,
  mountFileFromPath,
  pickLocalDocuments,
} from "./src/harness/rag";
import {
  createAppStore,
  makeSession,
  openOrCreateEmptyThread,
  titleOf,
} from "./src/store/useAppStore";
import { switchCloudModel } from "./src/store/cloud-keys";
import { syncSystemBars } from "./src/system-bar";
import { applyThemePreference } from "./src/theme";
import type { ArtifactItem, ChatMessage, ImageAttachment, Session } from "./src/types";

const mainWindowOpen = signal<boolean>(true);
const composerFocusNonce = signal(0);
const focusComposer = () => composerFocusNonce.update((n) => n + 1);

function App() {
  const platform = detectPlatform();
  const desktop = isDesktopPlatform();
  const mobile = isMobilePlatform();
  const shortcutLabel = quickAskShortcutLabel();

  const store = createAppStore(mobile);
  let lastActivityAt = Date.now();
  let idleUnloadedModelId: string | null = null;
  const activeSourcesPanel = signal<{
    msgId: string;
    sources: NonNullable<ChatMessage["sources"]>;
  } | null>(null);
  const lastSourcesSnapshot = signal<NonNullable<ChatMessage["sources"]>>([]);
  // Desktop multi-tab, resizable split-pane, inline preview URL, and multi-window state
  const openTabIds = signal<string[]>([store.activeSessionId()]);
  const sidebarWidth = signal<number>(240);
  const dockWidth = signal<number>(408);
  const previewUrl = signal<string>("");
  const resizingPane = signal<{ which: "sidebar" | "dock"; startX: number; startWidth: number } | null>(null);
  const extraWindows = signal<Array<{ id: string; sessionId: string }>>([]);
  let extraWindowSeq = 0;

  // Hydrate persisted desktop split-pane widths
  if (desktop) {
    void Storage.getItem("stoa_pane_widths_v1")
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw) as { sidebar?: number; dock?: number };
        if (typeof parsed.sidebar === "number" && Number.isFinite(parsed.sidebar)) {
          sidebarWidth.set(Math.max(196, Math.min(360, Math.round(parsed.sidebar))));
        }
        if (typeof parsed.dock === "number" && Number.isFinite(parsed.dock)) {
          dockWidth.set(Math.max(320, Math.min(680, Math.round(parsed.dock))));
        }
      })
      .catch(() => undefined);
  }
  const persistPaneWidths = () => {
    if (!desktop) return;
    void Storage.setItem(
      "stoa_pane_widths_v1",
      JSON.stringify({ sidebar: sidebarWidth(), dock: dockWidth() }),
    ).catch(() => undefined);
  };

  effect(() => {
    const activeId = store.activeSessionId();
    const validIds = new Set(store.sessions().map((s) => s.id));
    openTabIds.update((prev) => {
      const pruned = prev.filter((id) => validIds.has(id));
      if (!activeId || !validIds.has(activeId)) return pruned;
      if (pruned.includes(activeId)) return pruned;
      return [...pruned, activeId].slice(-6);
    });
  });

  const closeTab = (id: string) => {
    const cur = openTabIds();
    const next = cur.filter((x) => x !== id);
    openTabIds.set(next);
    if (store.activeSessionId() === id && next.length > 0) {
      selectSession(next[next.length - 1]);
    }
  };

  const openSecondaryWindow = () => {
    const s = makeSession();
    const dir = store.workspaceDir();
    if (dir) s.workspaceDir = dir;
    store.sessions.set([s, ...store.sessions()]);
    const id = `win-${Date.now().toString(36)}-${++extraWindowSeq}`;
    extraWindows.update((list) => [...list, { id, sessionId: s.id }]);
  };

  const toggleIntegratedTerminal = () => {
    if (store.workspacePanelOpen() && store.rightDockTab() === "terminal") {
      store.workspacePanelOpen.set(false);
    } else {
      batch(() => {
        store.rightDockTab.set("terminal");
        store.workspacePanelOpen.set(true);
      });
    }
  };

  const startResizeSidebar = (e: PressEvent) => {
    resizingPane.set({ which: "sidebar", startX: e.pagePosition.x, startWidth: sidebarWidth() });
  };
  const startResizeDock = (e: PressEvent) => {
    resizingPane.set({ which: "dock", startX: e.pagePosition.x, startWidth: dockWidth() });
  };

  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  function showNotice(msg: string, isFailure = false, action?: NoticeAction) {
    batch(() => {
      store.notice.set(msg);
      store.isNoticeFailure.set(isFailure);
      store.noticeAction.set(action ?? null);
    });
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
    const duration = action ? Math.max(7000, noticeDuration(trimmed)) : noticeDuration(trimmed);
    noticeTimer = setTimeout(() => {
      if (store.notice() === msg) {
        batch(() => {
          store.notice.set("");
          store.noticeAction.set(null);
        });
      }
      noticeTimer = null;
    }, duration);
  }

  function showPermissionDeniedNotice(msg: string) {
    if (!mobile || !isMobileNative) {
      showNotice(msg, true);
      return;
    }
    void AppSettings.available()
      .then((ok) => {
        showNotice(
          msg,
          true,
          ok
            ? {
                label: tr(store.locale(), "notify.openSystemSettings"),
                onPress: () => void AppSettings.open().catch(() => undefined),
              }
            : undefined,
        );
      })
      .catch(() => showNotice(msg, true));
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
          workSheet.close();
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
    voiceTranscript,
    voiceElapsedSec,
    voiceLang,
    speakingMsgId,
    cycleVoiceLang,
    handleCancelVoice,
    handleFinishVoice,
    handleToggleVoiceDictation,
    handleToggleSpeak,
  } = createVoiceController({
    desktop,
    store,
    focusComposer,
    showNotice,
    onSendPrompt: (text) => void sendPrompt(text),
  });

  const setRemotePermission = (next: "readonly" | "ask") => {
    const cfg = store.remoteDesktop();
    if (!cfg) return;
    void setRemoteDesktopPermission(cfg, next)
      .then(() => {
        store.remotePermissionMode.set(next);
        showNotice(
          tr(store.locale(), "mobileHub.permissionSwitched", {
            mode: tr(
              store.locale(),
              next === "readonly" ? "composer.permReadonlyTitle" : "composer.permAskTitle",
            ),
          }),
        );
      })
      .catch((err) => showNotice(err instanceof Error ? err.message : String(err), true));
  };

  const remoteBridge = createRemoteBridgeController({ store, showNotice });
  const notificationsOpen = signal(false);
  const computerPageOpen = signal(false);
  const settingsDetailOpen = signal(false);
  const mobileAutoExpandManualPair = signal(false);
  const remoteModelSheetOpen = signal(false);
  const terminalListOpen = signal(false);
  const openingTerminalId = signal<string | null>(null);
  /** On a phone these cover the chat, so a request behind them is not seen. */
  const phoneOverlays = () => [
    computerPageOpen,
    notificationsOpen,
    remoteModelSheetOpen,
    terminalListOpen,
    remoteBridge.remoteScreenOpen,
    store.searchOpen,
    store.sidebarOpen,
  ];
  /** These lead to other conversations, so a request is not raised over them; the list marks who waits. */
  const threadLists = [store.searchOpen, store.sidebarOpen];

  trackAskCover(
    store,
    () =>
      store.drawerOpen() ||
      (mobile &&
        (phoneOverlays().some((o) => o() && !threadLists.includes(o)) ||
          workSheet.view() !== null ||
          Boolean(activeSourcesPanel()))),
    () => store.searchOpen() || isActionMenuOpen(),
  );

  // Close the native RemoteScreen <Dialog> whenever a higher-priority pairing/approval/question modal appears,
  // because <Dialog> renders in a separate native presentation layer above root modals.
  effect(() => {
    if (!remoteBridge.remoteScreenOpen()) return;
    if (
      remoteBridge.pendingPairLink() ||
      (!store.asksInPage() && (store.pendingApproval() || store.pendingAskUser()))
    ) {
      remoteBridge.remoteScreenOpen.set(false);
    }
  });

  registerMobileBackHandler({
    mobile,
    store,
    pendingPairLink: remoteBridge.pendingPairLink,
    remoteScreenOpen: remoteBridge.remoteScreenOpen,
    notificationsOpen,
    settingsDetailOpen,
    closeWorkSheet: () => workSheet.close(),
    activeSourcesPanel,
    terminalListOpen,
    remoteModelSheetOpen,
    computerPageOpen,
    voiceRecording,
    handleCancelVoice,
  });

  function openDrawer(tab: SettingsTab) {
    if (mobile && isMobileNative) {
      // The computer has the models a paired phone uses
      if (tab === "models" && paired()) {
        if (store.remoteConnected()) remoteModelSheetOpen.set(true);
        else openConnectPage();
        return;
      }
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
    showNotice(err instanceof Error ? err.message : String(err), true);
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

  function selectSession(id: string, messageId?: string) {
    batch(() => {
      store.jumpToMessage.set(messageId ? { sessionId: id, messageId } : null);
      computerPageOpen.set(false);
      if (mobile) store.sidebarOpen.set(false);
      activeSourcesPanel.set(null);
      store.activeSessionId.set(id);
      store.mainView.set("chat");
    });
    markResultsRead(id);
    if (store.sessions().find((s) => s.id === id)?.unread) {
      updateSession(id, (s) => ({ ...s, unread: false }));
    }
  }

  /** The deletions the offer on screen brings back, all together. */
  let deletedNow: { offer: { text: string; undo: () => void }; count: number } | null = null;

  function deleteSessions(ids: string[]) {
    const title = titleOf(store.sessions().find((s) => s.id === ids[0]), store.t());
    const lostFiles = store.sessions().reduce((n, s) => n + (ids.includes(s.id) ? (s.workCopy?.changed ?? 0) : 0), 0);
    const isUncounted = store.sessions().some((s) => ids.includes(s.id) && s.workCopy && s.workCopy.changed === undefined);
    const lost = isUncounted
      ? tr(store.locale(), "workCopy.deletedUncounted")
      : lostFiles > 0
        ? tr(store.locale(), "workCopy.deletedWith", { count: lostFiles })
        : "";
    const bringBack = deleteSessionsWithUndo(store, ids);
    // Aborting comes second: what the answer had so far is kept first
    const queueAgain = turns.discardSessions(ids);
    for (const id of ids) clearSessionApprovals(id);
    const earlier = deletedNow && store.undoOffer() === deletedNow.offer ? deletedNow : null;
    const count = ids.length + (earlier?.count ?? 0);
    const deleted =
      count === 1
        ? tr(store.locale(), "notices.deletedThread", { title })
        : tr(store.locale(), "notices.deletedThreads", { count });
    const undo = () => {
      bringBack();
      queueAgain();
    };
    const offer = offerUndo(store, [deleted, lost].filter(Boolean).join(" "), undo, earlier !== null);
    deletedNow = { offer, count };
  }

  const actions = createEngineActions({
    desktop,
    store,
    showNotice,
    onActivity: () => {
      lastActivityAt = Date.now();
    },
    onSendPrompt: (text, imgs) => void sendPrompt(text, undefined, imgs),
    onRemoteCommand: (cmd) =>
      dispatchRemoteCommand(cmd, {
        store,
        keepDeletedSession,
        sendPrompt: (text, sid, imgs) => void sendPrompt(text, sid, imgs),
        abortTurn,
        steerQueued: (sid) => turns.steerNow(sid),
        removeQueued: (id) => void turns.removeQueued(id),
        ensureMessagesLoaded: turns.ensureMessagesLoaded,
        setPermissionMode,
        startLocalModel: (spec) => void actions.handleStartModel(spec),
        activateCloudModel,
        replyActions,
        mergeCopy: turns.mergeCopy,
        discardCopy: turns.discardCopy,
        terminal,
      }),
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
      offerUndo: (text, undo) => void offerUndo(store, text, undo),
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
    refreshWorkspaceFiles: (dir) => actions.refreshWorkspaceFiles(dir),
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
  const { sendPrompt, handleRegenerate, handleSwitchVersion, abortTurn } = turns;

  const replyActions = createReplyActions({
    store,
    ensureMessagesLoaded: turns.ensureMessagesLoaded,
    updateSession,
    isFolderTaken: turns.isFolderTaken,
  });
  const terminal = createTerminalSessions({
    store,
    showNotice,
    ensureMessagesLoaded: turns.ensureMessagesLoaded,
    useProgram: (agent) => {
      // The model that was picked for it stays
      if (store.cliPermission()?.id === agent) return;
      const cli = store.readyClis().find((c) => c.id === agent);
      if (cli) useCli(cli);
    },
  });
  const computer = createComputerRequests({
    store,
    showNotice,
    send: askComputer,
    onOpened: (id) => {
      // Closed meanwhile, the list is not to change the page any more
      if (!terminalListOpen()) return;
      terminalListOpen.set(false);
      selectSession(id);
    },
  });
  /** A computer with an older version does not name its folders, and cannot list these either. */
  const hasTerminal = () =>
    desktop ? store.readyClis().length > 0 : paired() && store.remoteConnected() && store.remoteFolders() !== null;
  const openTerminalList = () => {
    terminalListOpen.set(true);
    if (desktop) void terminal.refresh();
    else computer.listTerminal();
  };
  const openTerminalSession = async (id: string) => {
    if (!desktop) {
      computer.openTerminal(id);
      return;
    }
    openingTerminalId.set(id);
    const isThere = await terminal.open(id);
    openingTerminalId.set(null);
    // Closed meanwhile, the list is not to change the page any more
    if (!isThere || !terminalListOpen()) return;
    terminalListOpen.set(false);
    selectSession(id);
  };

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
      workSheet.view() === null &&
      !store.drawerOpen() &&
      store.activeSession().id === id,
    refreshWorkspaceFiles: (dir) => actions.refreshWorkspaceFiles(dir),
    refreshHealth: () => actions.refreshHealth(),
    refreshModelsAndGgufs: () => actions.refreshModelsAndGgufs(),
    loadMcpRegistry: () => actions.handleLoadMcpRegistry(),
    startModel: async (m, opts) => {
      await actions.handleStartModel(m, opts);
    },
    autoStartGateway: async () => {
      await actions.autoStartGateway();
    },
    stopEngine: () => actions.handleStopEngine(),
    sendPrompt: (text, sessionId) => void sendPrompt(text, sessionId, []),
    onReportSettled: (about) => computer.clearPendingFor(about),
    onLaunched: () => void turns.startWaiting(),
    cancelPendingPrompts,
    onPairDeepLink: (raw) => void remoteBridge.pairDesktopFromDeepLink(raw),
    onAskDeepLink: (prompt) => {
      openOrCreateEmptyThread(store);
      store.draft.set(prompt);
    },
    onNewDeepLink: () => {
      openOrCreateEmptyThread(store);
    },
  });

  // Auto-open the desktop WYSIWYG Simulator pane whenever the AI interacts with a simulator
  effect(() => {
    if (!desktop) return;
    onSimulatorAiActivity(() => {
      batch(() => {
        store.rightDockTab.set("simulator");
        store.workspacePanelOpen.set(true);
      });
    });
    cleanup(() => onSimulatorAiActivity(null));
  });

  // Native macOS Menu Bar, Tray, and Quit Mode
  effect(() => {
    if (!desktop) return;
    const runningSpec = store.allModels().find((m) => m.id === store.runningModelId()) ?? null;
    syncSystemBars({
      locale: store.locale(),
      shortcutLabel,
      runningModelName: runningSpec ? runningSpec.name : null,
      isGenerating: store.isGenerating(),
      enableThinking: store.enableThinking(),
      onNewThread: () => {
        openOrCreateEmptyThread(store);
        focusComposer();
      },
      onExportMarkdown: () => void actions.handleExportSession(),
      onOpenQuickAsk: () => store.quickAskOpen.set(true),
      onToggleSidebar: () => store.sidebarOpen.update((v) => !v),
      onOpenModels: () => openDrawer("models"),
      onOpenEngine: () => openDrawer("general"),
      onToggleThinking: () => {
        const next = !store.enableThinking();
        batch(() => {
          store.enableThinking.set(next);
          store.reasoningEffort.set(next ? "high" : "none");
        });
      },
      onStopEngine: actions.handleStopEngine,
      onCheckUpdates: () => {
        void checkAndDownloadOta({
          locale: store.locale(),
          desktop,
          quiet: false,
          onNotice: showNotice,
          isReplying: store.isGenerating,
        });
      },
    });
  });

  // Background quiet OTA .nshpkg check (launch + hourly poll + foreground resume)
  effect(() => {
    if (!store.hydrated()) return;
    const launchTimer = setTimeout(() => {
      void checkAndDownloadOta({
        locale: store.locale(),
        desktop,
        quiet: true,
        onNotice: showNotice,
      });
    }, 4000);
    const pollTimer = setInterval(() => {
      void checkOtaIfStale({
        locale: store.locale(),
        desktop,
        minIntervalMs: OTA_POLL_INTERVAL_MS / 2,
        onNotice: showNotice,
      });
    }, OTA_POLL_INTERVAL_MS);
    cleanup(() => {
      clearTimeout(launchTimer);
      clearInterval(pollTimer);
    });
  });

  let wasAppAwayForOta = false;
  effect(() => {
    if (!store.hydrated()) return;
    const state = lifecycle();
    if (state !== "active") {
      wasAppAwayForOta = true;
      return;
    }
    if (!wasAppAwayForOta) return;
    wasAppAwayForOta = false;
    void checkOtaIfStale({
      locale: store.locale(),
      desktop,
      minIntervalMs: OTA_RESUME_MIN_INTERVAL_MS,
      onNotice: showNotice,
    });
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
      toggleWebSearch: () => toggleWebSearch(),
      isCovered: () => notificationsOpen() || remoteBridge.remoteScreenOpen() || terminalListOpen(),
      store,
      openDrawer: toggleDrawer,
      chooseWorkspaceDir: () => void actions.handleChooseWorkspaceDir(),
      focusComposer,
      selectSession,
      deleteActiveSession: () => deleteSessions([store.activeSession().id]),
      onNewWindow: openSecondaryWindow,
      onToggleTerminalTab: toggleIntegratedTerminal,
      onSelectTabIndex: (idx) => {
        const target = openTabIds()[idx];
        if (target) selectSession(target);
      },
      showNotice,
      abortGeneration: () => abortTurn(store.activeSession().id),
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
      dismissPhonePage: () => {
        const page = mobile
          ? [remoteModelSheetOpen, terminalListOpen, store.sidebarOpen, computerPageOpen].find((open) => open())
          : undefined;
        page?.set(false);
        return page !== undefined;
      },
      dismissSourcesDrawer: () => {
        if (!activeSourcesPanel()) return false;
        activeSourcesPanel.set(null);
        return true;
      },
      dismissWorkSheet: workSheet.close,
    });
    cleanup(dispose);
  });

  // Persist drafts/deletes and cleanly stop desktop child servers before in-process OTA restarts
  effect(() => {
    let wasGatewayRunningBeforeOta = false;
    const unregisterOtaHook = registerBeforeOtaRestart(
      async () => {
        turns.setClosing(true);
        wasGatewayRunningBeforeOta = store.gatewayRunning();
        if (desktop) {
          shutdownAllAcpClients();
          stopWarmWhisperServer();
          disconnectChromeMcp();
          disconnectAllRegistryStdio();
          store.chromeMcpConn.set(null);
          store.mcpRegistryConns.set([]);
          store.connectedMobilePeers.set([]);
          store.gatewayRunning.set(false);
          store.runningModelId.set(null);
        }
        // The system may end the app any moment now, so what can be lost goes first
        await Promise.all([
          saveNow(),
          finishPendingDeletes(),
          ...(desktop ? [stopLocalGatewayAndWait(1200), stopManagedEngineAndWait(1200)] : []),
        ]);
      },
      () => {
        turns.setClosing(false);
        if (desktop && wasGatewayRunningBeforeOta && !store.gatewayRunning()) {
          void actions.autoStartGateway().catch(() => undefined);
        }
      },
    );
    cleanup(unregisterOtaHook);
  });

  // OS Event Bridge (reopen, global shortcut, stoa://, Finder files, clean shutdown)
  effect(() => {
    if (!desktop) return;
    const dispose = registerDesktopBridge({
      onUnreadFiles: noticeUnreadFiles,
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
        turns.setClosing(true);
        shutdownAllAcpClients();
        // The system may end the app any moment now, so what can be lost goes first
        await saveNow();
        await finishPendingDeletes();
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
    cleanup(() => {
      dispose();
    });
  });

  const contextPercent = store.contextPercent;

  const promptHistory = computed(() =>
    store
      .activeSession()
      .messages.filter((m) => m.role === "user" && m.content.trim().length > 0)
      .map((m) => m.content.trim())
      .reverse(),
  );

  onWriteUndone((toolCallId) => {
    store.sessions.update((list) =>
      list.map((s) => {
        const messages = s.messages.map((m) => withUndoneStep(m, toolCallId));
        return messages.some((m, i) => m !== s.messages[i]) ? { ...s, messages } : s;
      }),
    );
  });
  cleanup(() => onWriteUndone(null));

  const activeDeliverables = computed(() => {
    const seen = new Map<string, import("./src/types").DeliverableFile>();
    for (const m of store.activeSession().messages) {
      if (m.filesElsewhere) continue;
      for (const d of m.deliverables ?? []) {
        seen.set(d.path, d);
      }
    }
    return Array.from(seen.values()).reverse();
  });

  const paired = () => mobile && store.remoteDesktop() !== null;
  /** The computer takes only so many images with one message. */
  function attachImages(added: ImageAttachment[], threadId: string) {
    const all = [...store.pendingImages.of(threadId), ...added];
    const kept = paired() ? all.slice(0, MAX_REMOTE_IMAGES) : all;
    store.pendingImages.set(kept, threadId);
    if (kept.length < all.length) showNotice(tr(store.locale(), "remoteProblem.tooManyImages"));
  }
  const workSheet = createWorkSheet({
    store,
    isMirroring: () => paired() && store.localThreadsStash() !== null,
    requestWork: requestRemoteWork,
  });
  const newestResult = createNewestResult({
    store,
    isMirroring: () => paired() && store.localThreadsStash() !== null,
    requestWork: requestRemoteWork,
  });
  /** A thread whose request is not the one that was sent is waiting all the same. */
  const askingId = () => (store.pendingApproval() ?? store.pendingAskUser())?.sessionId ?? store.remoteWaitingIds()[0];
  const waitingThread = () =>
    paired() ? (store.sessions().find((s) => s.id === askingId()) ?? null) : null;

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
    const dir = store.openFolder();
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

  function noticeUnreadFiles(names: string[]) {
    showNotice(tr(store.locale(), "notices.unreadFiles", { names: names.join(", ") }), true);
  }

  function insertAtMention(item: { label: string; fullPath?: string; attached: boolean }) {
    store.draft.set(store.draft().replace(/(^|\s)@[^\s@]*$/, `$1@${item.label} `));
    if (!item.attached && item.fullPath) {
      const threadId = store.activeSessionId();
      void mountFileFromPath(item.fullPath).then((doc) => {
        if (doc) {
          store.attachedDocs.update(
            (list) => (list.some((d) => d.name === doc.name) ? list : [...list, doc]),
            threadId,
          );
          showNotice(tr(store.locale(), "notices.mountedFile", { name: doc.name }));
        } else noticeUnreadFiles([item.label]);
      });
    }
  }

  const PERMISSION_DESC = {
    ask: "composer.permAskDesc",
    auto: "composer.permAutoDesc",
    readonly: "composer.permReadonlyDesc",
  } as const;

  function setPermissionMode(next: "ask" | "readonly" | "auto") {
    batch(() => {
      store.permissionMode.set(next);
      // The phone's own command says so afterwards
      store.isReadonlyFromPhone.set(false);
    });
    clearSessionApprovals();
    showNotice(tr(store.locale(), PERMISSION_DESC[next]));
  }

  function pickCliMode(cli: string, mode: string | null) {
    store.pickCliMode(cli, mode);
    clearSessionApprovals();
    const now = store.cliPermission();
    if (!now) return;
    const note = cliPermissionNote(store.locale(), now);
    // Without an adapter the running program cannot be told
    const isLater = !now.canAsk && store.isGenerating();
    showNotice(isLater ? `${note} ${tr(store.locale(), "perm.noteNextMessage")}` : note);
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
    switchCloudModel(store, { baseUrl: resolvedBaseUrl, apiKey: key, model });
    const label = store.locale() === "zh" && prov.labelZh ? prov.labelZh : prov.label;
    showNotice(`${label} · ${model}`);
  }

  /** A signed-in subscription that can answer at once, while nothing on this computer can. */
  const readyCli = () =>
    desktop && Object.keys(store.cachedModels()).every((id) => !store.cachedModels()[id])
      ? (store.readyClis()[0] ?? null)
      : null;

  const subscriptionName = (cli: DetectedCliAgent) => cli.label.replace(/ CLI\b.*$/, "");
  const useCli = (cli: DetectedCliAgent) => {
    store.autoRoute.set(false);
    activateCloudModel(cli.providerId as CloudProviderId, cli.discoveredModels[0]);
  };
  if (desktop) {
    registerFirstModel(store, readyCli, (cli) => {
      useCli(cli);
      showNotice(tr(store.locale(), "home.foundSubscription", { name: subscriptionName(cli) }));
    });
  }

  const queuedHere = computed(() => {
    const here = store.activeSession().id;
    const isRunning = store.isOpenRunning() || store.startingIds().includes(here);
    return store
      .queued()
      .filter((q) => q.sessionId === here)
      .map((q) => ({ id: q.id, text: q.text, willRead: q.supplement && isRunning }));
  });

  const isWebSearchOn = () => (paired() ? store.remoteWebSearchEnabled() : store.webSearchEnabled());
  /** Returns whether it is on now, or null when the computer could not be told. */
  const toggleWebSearch = async (): Promise<boolean | null> => {
    const cfg = mobile ? store.remoteDesktop() : null;
    if (!cfg) {
      store.webSearchEnabled.update((v) => !v);
      return store.webSearchEnabled();
    }
    const next = !store.remoteWebSearchEnabled();
    store.remoteWebSearchEnabled.set(next);
    try {
      await setRemoteDesktopTurnOptions(cfg, { webSearchEnabled: next });
      return next;
    } catch (err) {
      store.remoteWebSearchEnabled.set(!next);
      reportRemoteError(err);
      return null;
    }
  };

  const isConnecting = () => paired() && !store.remoteConnected() && !store.remoteLastError();
  const offlineReason = () => (paired() && !store.remoteConnected() ? store.remoteLastError() : "");
  const retryThread = () => {
    const cfg = mobile ? store.remoteDesktop() : null;
    const { id } = store.activeSession();
    if (!cfg) updateSession(id, (s) => ({ ...s, loadError: undefined }));
    else if (!store.remoteConnected()) remoteBridge.retryRemoteConnection();
    else {
      updateSession(id, (s) => ({ ...s, loadError: undefined }));
      void requestRemoteSession(cfg, id).catch((err) => {
        updateSession(id, (s) => (s.messagesLoaded === false ? { ...s, loadError: true } : s));
        reportRemoteError(err);
      });
    }
  };

  const renderComposer = (popoverPlacement: "up" | "down" = "up", task?: TaskComposerOptions) => (
    <Composer
      t={store.t}
      locale={store.locale}
      desktop={desktop}
      popoverPlacement={popoverPlacement}
      draft={store.draft}
      onDraftChange={(v) => store.draft.set(v)}
      queued={queuedHere}
      canSteerNow={store.isOpenRunning}
      onSteerNow={() => {
        const cfg = !desktop ? store.remoteDesktop() : null;
        const sid = store.activeSession().id;
        if (cfg) {
          void sendRemoteSteerQueued(cfg, sid).catch((err) => {
            showNotice(err instanceof Error ? err.message : String(err), true);
          });
          return;
        }
        turns.steerNow(sid);
      }}
      onEditQueued={(id) => {
        const cfg = !desktop ? store.remoteDesktop() : null;
        if (cfg) {
          const item = store.queued().find((q) => q.id === id);
          if (!item) return;
          store.queued.update((list) => list.filter((q) => q.id !== id));
          const cachedImgs = takeCachedRemoteQueuedImages(item.sessionId, item.text);
          if (cachedImgs && cachedImgs.images.length > 0) {
            attachImages(cachedImgs.images, item.sessionId);
          }
          if (!cachedImgs?.imageOnly) {
            const curDraft = store.draft().trim();
            store.draft.set(curDraft ? `${item.text}\n${curDraft}` : item.text, item.sessionId);
          }
          focusComposer();
          if (!id.startsWith("opt-q-")) {
            void sendRemoteRemoveQueued(cfg, id).catch((err) => {
              showNotice(err instanceof Error ? err.message : String(err), true);
            });
          }
          return;
        }
        turns.editQueued(id);
        focusComposer();
      }}
      onRemoveQueued={(id) => {
        const cfg = !desktop ? store.remoteDesktop() : null;
        if (cfg) {
          const item = store.queued().find((q) => q.id === id);
          if (item) takeCachedRemoteQueuedImages(item.sessionId, item.text);
          store.queued.update((list) => list.filter((q) => q.id !== id));
          if (!id.startsWith("opt-q-")) {
            void sendRemoteRemoveQueued(cfg, id).catch((err) => {
              if (item) {
                store.queued.update((list) => (list.some((q) => q.id === id) ? list : [...list, item]));
              }
              showNotice(err instanceof Error ? err.message : String(err), true);
            });
          }
          return;
        }
        void turns.removeQueued(id);
      }}
      atMentionMatches={atMentionMatches}
      onInsertAtMention={insertAtMention}
      slashMatches={slashMatches}
      onExecuteSlash={executeSlashCommand}
      activePopover={store.activePopover}
      onOpenPopover={store.openPopover}
      onTogglePopover={store.togglePopover}
      onClosePopover={store.closePopover}
      modelLabel={store.currentModelDisplay}
      allModels={store.allModels}
      routeTarget={store.routeTarget}
      runningModelId={store.runningModelId}
      cachedModels={store.cachedModels}
      cloudConfig={store.cloudConfig}
      cloudProviderKeys={store.cloudProviderKeys}
      cloudProviderUrls={store.cloudProviderUrls}
      cloudProviderModels={store.cloudProviderModels}
      onSelectLocalModel={(m) => {
        const managesOwnWeights =
          store.engineBackend() === "mlx" || m.preferredBackend === "fermion";
        if (!m.isCustom && !managesOwnWeights && !store.cachedModels()[m.id]) {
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
        if (store.activeSession().workCopy) {
          showNotice(tr(store.locale(), "workCopy.folderFixed"), true);
          return;
        }
        clearWorkspace(store);
      }}
      permissionMode={store.permissionMode}
      cliPermission={store.cliPermission}
      onPickCliMode={pickCliMode}
      onSetPermissionMode={setPermissionMode}
      attachedDocs={store.attachedDocs}
      onPickDocs={() => {
        const threadId = store.activeSessionId();
        void pickLocalDocuments().then(({ docs, unread }) => {
          if (docs.length > 0) {
            store.attachedDocs.update((list) => [...list, ...docs], threadId);
            showNotice(tr(store.locale(), "notices.mountedFiles", { count: docs.length }));
          }
          if (unread.length > 0) {
            noticeUnreadFiles(unread);
          }
        });
      }}
      onRemoveDoc={(id) =>
        store.attachedDocs.update((list) => list.filter((d) => d.id !== id))
      }
      pendingImages={store.pendingImages}
      onTakePhoto={
        desktop
          ? undefined
          : () => {
              const threadId = store.activeSessionId();
              void takeCameraPhoto().then((res) => {
                if (res.status === "ok") {
                  attachImages([res.image], threadId);
                } else if (res.status === "denied") {
                  showPermissionDeniedNotice(tr(store.locale(), "composer.cameraDenied"));
                } else if (res.status === "unavailable") {
                  showNotice(tr(store.locale(), "composer.cameraUnavailable"), true);
                }
              });
            }
      }
      onPickImages={() => {
        const threadId = store.activeSessionId();
        void pickLocalImages().then((picked) => {
          attachImages(picked, threadId);
        });
      }}
      onPasteImage={() => {
        const threadId = store.activeSessionId();
        void pasteClipboardImage().then((img) => {
          if (img) attachImages([img], threadId);
          else showNotice(tr(store.locale(), "notices.noClipboardImage"), true);
        });
      }}
      onRemoveImage={(id) =>
        store.pendingImages.update((list) => list.filter((i) => i.id !== id))
      }
      webSearchEnabled={isWebSearchOn}
      onToggleWebSearch={() => void toggleWebSearch()}
      enableThinking={() =>
        mobile && store.remoteDesktop() !== null ? store.remoteEnableThinking() : store.enableThinking()
      }
      onToggleThinking={() => {
        if (mobile && store.remoteDesktop() !== null) {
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
        const next = !store.enableThinking();
        batch(() => {
          store.enableThinking.set(next);
          store.reasoningEffort.set(next ? "high" : "none");
        });
      }}
      reasoningEffort={store.reasoningEffort}
      onSetReasoningEffort={(level) => {
        if (mobile && store.remoteDesktop() !== null) {
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          const prevOn = store.remoteEnableThinking();
          const prevEffort = store.reasoningEffort();
          const nextOn = level !== "none";
          batch(() => {
            store.remoteEnableThinking.set(nextOn);
            store.reasoningEffort.set(level);
          });
          void setRemoteDesktopTurnOptions(cfg, { enableThinking: nextOn }).catch((err) => {
            batch(() => {
              store.remoteEnableThinking.set(prevOn);
              store.reasoningEffort.set(prevEffort);
            });
            reportRemoteError(err);
          });
          return;
        }
        batch(() => {
          store.reasoningEffort.set(level);
          store.enableThinking.set(level !== "none");
        });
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
      isGenerating={() => store.isOpenRunning() || store.startingIds().includes(store.activeSessionId())}
      canSend={store.canSend}
      focusNonce={composerFocusNonce}
      isCovered={() =>
        mobile
          ? store.overlayActive() || threadLists.some((o) => o()) || isActionMenuOpen()
          : store.overlayActive() || store.activePopover() !== null || isActionMenuOpen()
      }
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
      voiceTranscript={voiceTranscript}
      voiceElapsedSec={voiceElapsedSec}
      voiceLang={voiceLang}
      onCycleVoiceLang={cycleVoiceLang}
      onCancelVoice={() => void handleCancelVoice()}
      onFinishVoice={() => void handleFinishVoice(false)}
      onSendVoice={() => void handleFinishVoice(true)}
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
      placeholder={
        task
          ? () => task.placeholder
          : () => tr(store.locale(), store.openQuestion() ? "task.answerHere" : "composer.placeholderMobile")
      }
      hideWorkspace={task?.hideWorkspace}
      taskControls={task?.controls}
      onSend={() => {
        if (task) task.onSend();
        else void sendPrompt();
      }}
      onStop={() => abortTurn(store.activeSession().id)}
    />
  );

  const sendResolvePrompt = (id: string, conflicts: string[] = [], unmarked: string[] = []) =>
    void sendPrompt(
      tr(store.locale(), "workCopy.resolvePrompt", { files: conflicts.filter((f) => !unmarked.includes(f)).join(", ") }),
      id,
      [],
    );

  const phoneCopy = () => (paired() ? (store.remotePlaces()[store.activeSessionId()]?.copy ?? null) : null);
  const copyRequests = signal<Record<string, "merge" | "discard">>({});
  const askAboutCopy = (kind: "merge" | "discard") => {
    const sessionId = store.activeSessionId();
    copyRequests.update((all) => ({ ...all, [sessionId]: kind }));
    computer.ask(sessionId, { type: kind === "merge" ? "merge_copy" : "discard_copy", sessionId });
  };
  const renderPhoneCopy = () => (
    <WorkCopyBar
      locale={store.locale}
      sessionId={store.activeSessionId}
      copy={phoneCopy}
      busy={() =>
        store.isOpenRunning() ||
        store.awaitedReports().includes(store.activeSessionId())
      }
      offline={() => !store.remoteConnected()}
      locked={store.remotePermissionLocked}
      large
      waitingFor={() => {
        const id = store.activeSessionId();
        const isWaiting = store.remoteConnected() && store.awaitedReports().includes(id);
        return isWaiting ? (copyRequests()[id] ?? null) : null;
      }}
      onMerge={() => askAboutCopy("merge")}
      onDiscard={() => askAboutCopy("discard")}
      onResolve={() => sendResolvePrompt(store.activeSessionId(), phoneCopy()?.conflicts, phoneCopy()?.unmarked)}
    />
  );

  const folderName = (path: string) => path.split(/[/\\]/).filter(Boolean).pop() ?? "";
  const phonePlace = () => store.remotePlaces()[store.activeSessionId()];
  /** Where a new conversation started on this phone will work. */
  const phoneFolder = () =>
    paired() ? phonePlace()?.chosen || phonePlace()?.folder || store.remoteWorkspaceDir() : "";
  const choosePhoneFolder = () => {
    const id = store.activeSessionId();
    openActionMenu({
      title: tr(store.locale(), "phoneFolder.choose"),
      items: (store.remoteFolders() ?? []).map((folder) => ({
        id: folder,
        label: folderName(folder),
        note: folder,
        icon: "folder",
        checked: folder === phoneFolder(),
        onSelect: () => store.remotePlaces.update((all) => ({ ...all, [id]: { ...(all[id] ?? { folder: "", copy: null }), chosen: folder } })),
      })),
    });
  };
  const renderPhoneFolder = () => (
    <If when={paired() && (store.remoteFolders()?.length ?? 0) > 0}>
      <View
        role="button"
        accessibilityLabel={`${tr(store.locale(), "phoneFolder.choose")}: ${folderName(phoneFolder())}`}
        class="self-start max-w-full h-11 px-3 rounded-xl active:bg-muted flex-row items-center gap-1.5"
        onPress={choosePhoneFolder}
      >
        <Icon name="folder" size={14} tone="muted" />
        <Text class="shrink min-w-0 text-sm text-muted-foreground" style={{ numberOfLines: 1 }}>
          {folderName(phoneFolder()) || tr(store.locale(), "phoneFolder.none")}
        </Text>
        <Icon name="chevron-down" size={12} tone="muted" />
      </View>
    </If>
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
                {tr(store.locale(), "task.waitingElsewhere", { title: titleOf(waitingThread(), store.t()) })}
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

  async function pickTaskFolder(): Promise<string | null> {
    const picked = await FileDialog.openFolder({ title: store.t().workspaceFolder }).catch(() => null);
    if (!picked) return null;
    const home = safeHomedir();
    if (home && isInsideHome(picked, home)) return picked;
    showNotice(tr(store.locale(), "notices.folderOutsideHome", { folder: picked }), true);
    return null;
  }

  const renderScheduledPage = () => (
    <ScheduledPage
      locale={store.locale}
      tasks={store.scheduledTasks}
      folder={store.workspaceDir}
      onPickFolder={pickTaskFolder}
      onAddTask={(draft) => {
        const now = Date.now();
        const first = formatMoment(nextRunAt(addTask(store, draft, now), now), now, store.locale());
        showNotice(tr(store.locale(), "notices.addedTask", { title: draft.title, first }));
      }}
      onEditTask={(id, draft) => {
        const now = Date.now();
        const task = editTask(store, id, draft, now);
        if (!task?.enabled) return;
        const next = formatMoment(nextRunAt(task, now), now, store.locale());
        showNotice(tr(store.locale(), "notices.changedTask", { title: draft.title, next }));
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
      onRunTaskNow={(task) => {
        const id = runTask(store, task, (text, threadId) => void sendPrompt(text, threadId, []));
        batch(() => {
          store.activeSessionId.set(id);
          store.mainView.set("chat");
        });
      }}
      onDeleteTask={(id) =>
        store.scheduledTasks.update((list) => list.filter((tk) => tk.id !== id))
      }
    />
  );

  const openArtifact = (art: ArtifactItem) => {
    batch(() => {
      store.activeArtifact.set(art);
      store.rightDockTab.set("artifact");
      store.workspacePanelOpen.set(true);
    });
  };
  const openSimulatorPanel = () => {
    batch(() => {
      store.rightDockTab.set("simulator");
      store.workspacePanelOpen.set(true);
    });
  };
  const openWorkspaceFile = (filePath: string, line?: number) => {
    batch(() => {
      store.jumpToFile.set({ path: filePath, line });
      store.rightDockTab.set("files");
      store.workspacePanelOpen.set(true);
    });
  };
  const quoteReply = (rawText: string) => {
    const clean = rawText.replace(/\s+/g, " ").trim().slice(0, 220);
    if (!clean) return;
    const quote = `> ${clean}${rawText.trim().length > 220 ? "…" : ""}\n\n`;
    store.draft.set(store.draft() ? `${quote}${store.draft()}` : quote);
    focusComposer();
  };
  const enableWebAndRetry = (msgId: string) => {
    store.webSearchEnabled.set(true);
    void handleRegenerate(msgId);
  };
  const toggleSources = (msgId: string, sources: NonNullable<ChatMessage["sources"]>) => {
    if (activeSourcesPanel()?.msgId === msgId) {
      activeSourcesPanel.set(null);
      return;
    }
    batch(() => {
      store.workspacePanelOpen.set(false);
      lastSourcesSnapshot.set(sources);
      activeSourcesPanel.set({ msgId, sources });
    });
  };
  const toggleWorkspacePanel = () => {
    const opening = !store.workspacePanelOpen();
    batch(() => {
      if (opening && activeDeliverables().length > 0 && store.rightDockTab() === "files") {
        store.rightDockTab.set("changes");
      }
      store.workspacePanelOpen.set(opening);
    });
  };
  const startNewItem = () => {
    batch(() => {
      activeSourcesPanel.set(null);
      openOrCreateEmptyThread(store);
    });
    focusComposer();
  };
  const startNewInWorkspace = (dir: string) => {
    batch(() => {
      activeSourcesPanel.set(null);
      store.workspaceDir.set(dir);
      const created = makeSession();
      created.workspaceDir = dir;
      store.sessions.set([created, ...store.sessions()]);
      store.activeSessionId.set(created.id);
      store.mainView.set("chat");
    });
    focusComposer();
  };

  const desktopTurnActions: TurnActions = {
    onRegenerate: (id) => void handleRegenerate(id),
    onEditAndBranch: actions.handleEditAndBranch,
    onFork: (id) => forkSessionAtMessage(store, id, showNotice),
    onQuote: quoteReply,
    onSwitchVersion: handleSwitchVersion,
    onToggleSpeak: handleToggleSpeak,
    onContinue: () => void sendPrompt(tr(store.locale(), "chatExtra.continuePrompt"), undefined, []),
    onEnableWebAndRetry: enableWebAndRetry,
    onOpenModels: () => openDrawer("models"),
    onOpenArtifact: openArtifact,
    onOpenSimulator: openSimulatorPanel,
    onOpenFile: openWorkspaceFile,
    onToggleSources: toggleSources,
    onNotice: showNotice,
    onLookAtWork: (id) => void replyActions.look(store.activeSessionId(), id),
    workActions: (id) => store.workActions()[id] ?? null,
    onCommit: async (id, wanted) => {
      const { text, isFailure } = await replyActions.commit(store.activeSessionId(), id, wanted);
      showNotice(text, isFailure);
    },
  };

  return (
    <View
      class={`flex-1 ${desktop ? "flex-col" : "flex-row"} relative ${desktop ? desktopShellClass(platform) : "bg-background"}`}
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
      <View
        class="flex-1 flex-row min-h-0 min-w-0 relative"
        style={desktop && store.drawerOpen() ? { visibility: "hidden", pointerEvents: "none" } : undefined}
      >
      <If when={mobile && store.sidebarOpen()}>
        <Enter motion="fadeIn" duration={180} class="absolute inset-0 z-20">
          <View
            role="button"
            accessibilityLabel={tr(store.locale(), "a11y.closeSidebar")}
            class="absolute inset-0"
            style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
            onPress={() => store.sidebarOpen.set(false)}
          />
        </Enter>
      </If>
      <If when={desktop}>
        <TaskWorkbench
          store={store}
          turnActions={desktopTurnActions}
          speakingMsgId={speakingMsgId}
          notificationsOpen={notificationsOpen}
          terminalListOpen={terminalListOpen}
          unreadNotifications={unreadNotificationCount}
          onToggleNotifications={() => notificationsOpen.update((v) => !v)}
          renderComposer={renderComposer}
          scheduledPage={renderScheduledPage}
          onNew={startNewItem}
          onNewInWorkspace={startNewInWorkspace}
          onSelect={selectSession}
          openTabIds={openTabIds}
          onCloseTab={closeTab}
          sidebarWidth={sidebarWidth}
          onStartResizeSidebar={startResizeSidebar}
          onResetSidebarWidth={() => sidebarWidth.set(240)}
          touchesWindowRight={() => !store.workspacePanelOpen() && !Boolean(activeSourcesPanel())}
          onSend={() => void sendPrompt()}
          onDelete={deleteSessions}
          onExport={(id) => void actions.handleExportSession(id)}
          onUpdateSession={updateSession}
          onSetPermissionMode={setPermissionMode}
          onOpenModels={() => openDrawer("models")}
          subscription={() => {
            const cli = readyCli();
            return cli && { name: subscriptionName(cli), use: () => useCli(cli) };
          }}
          lookingForModel={() => isScanningClis() && detectedCliAgents() === null}
          onFocusComposer={focusComposer}
          hasTerminal={hasTerminal}
          onOpenTerminal={openTerminalList}
          onOpenSettings={() => toggleDrawer("general")}
          onMergeCopy={(id) => void turns.mergeCopy(id)}
          onDiscardCopy={(id) => void turns.discardCopy(id)}
          onResolveConflicts={({ id, workCopy }) => sendResolvePrompt(id, workCopy?.conflicts, workCopy?.unmarked)}
          onToggleFiles={toggleWorkspacePanel}
          onNotice={showNotice}
        />
      </If>
      <If when={!desktop}>
      <View
        class={`overflow-hidden flex-row transition-all duration-200 ease-out ${
          mobile
            ? store.sidebarOpen()
              ? "absolute top-0 bottom-0 left-0 z-30 w-5/6 max-w-80 opacity-100 shadow-2xl"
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
          activity={store.taskActivity}
          readOnly={() => paired() && store.localThreadsStash() !== null}
          remoteDeviceName={() => store.remoteDesktop()?.name ?? null}
          remoteConnected={store.remoteConnected}
          remoteConnecting={isConnecting}
          hiddenThreads={store.remoteHiddenThreads}
          onOpenComputer={mobile ? () => { store.sidebarOpen.set(false); openDrawer("network"); } : undefined}
          unreadNotifications={unreadNotificationCount}
          onOpenNotifications={mobile ? () => { store.sidebarOpen.set(false); notificationsOpen.set(true); } : undefined}
          hasTerminal={hasTerminal}
          onOpenTerminal={mobile ? () => { store.sidebarOpen.set(false); openTerminalList(); } : undefined}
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
          onRenameSession={(id, title) =>
            updateSession(id, (s) => ({ ...s, title, updatedAt: Date.now() }))
          }
          onTogglePinSession={(id) =>
            updateSession(id, (s) => ({ ...s, pinned: !s.pinned }))
          }
          onExportSession={(id) => void actions.handleExportSession(id)}
          onOpenSettings={() => {
            if (mobile) store.sidebarOpen.set(false);
            openDrawer("general");
          }}
          onApplyUpdate={() => {
            void applyDownloadedOta(store.locale(), desktop, showNotice, store.isGenerating);
          }}
        />
      </View>

      {/* Main Column */}
      <View
        class="flex-1 flex-col min-w-0 bg-background relative"
        style={{
          paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom),
          paddingLeft: safeArea().left,
          paddingRight: safeArea().right,
        }}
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
                  store.activePopover.set(null);
                  store.sidebarOpen.set(true);
                }
              }
            : undefined
        }
      >
        <TopBar
          t={store.t}
          locale={store.locale}
          isEmptyThread={store.isEmptyThread}
          sessionTitle={() => titleOf(store.activeSession(), store.t())}
          isWaiting={() => waitingThread()?.id === store.activeSession().id}
          hasNews={() =>
            unreadNotificationCount() > 0 ||
            otaState() === "ready" ||
            (waitingThread() !== null && waitingThread()?.id !== store.activeSession().id)
          }
          remoteDeviceName={() => store.remoteDesktop()?.name ?? null}
          remoteConnected={store.remoteConnected}
          remoteConnecting={isConnecting}
          modelLabel={store.currentModelDisplay}
          isModelReady={() =>
            (store.routeTarget() === "local" && store.status().state === "online") ||
            (store.routeTarget() === "cloud" &&
              isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()))
          }
          remoteModelLabel={() => {
            const name =
              store.remoteModelName() ||
              store.remoteAvailableModels().find((m) => m.active)?.label ||
              "";
            const auto = tr(store.locale(), "task.runsAuto");
            return !store.remoteAutoRoute() ? name : name ? `${auto} · ${name}` : auto;
          }}
          onOpenRemoteModels={() => remoteModelSheetOpen.set(true)}
          onToggleSidebar={() => store.sidebarOpen.update((v) => !v)}
          onOpenModels={() => {
            store.modelsSubTab.set("cloud");
            openDrawer("models");
          }}
          onOpenNetwork={openConnectPage}
          onNewThread={() => {
            activeSourcesPanel.set(null);
            openOrCreateEmptyThread(store);
            focusComposer();
          }}
        />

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
                offlineReason={offlineReason}
                onRetryLoad={retryThread}
                olderOnComputer={() => store.remoteCuts()[store.activeSessionId()]?.omitted ?? 0}
                messages={() => store.activeSession().messages}
                streamingOverlay={store.streamingOverlay}
                isGenerating={store.isOpenRunning}
                waiting={() => waitingThread()?.id === store.activeSession().id}
                clockGap={store.remoteClockGap}
                readOnly={() => paired() && store.localThreadsStash() !== null}
                jumpTo={() => store.jumpTargetIn(store.activeSessionId())}
                onJumped={() => store.jumpToMessage.set(null)}
                progressDots={store.progressDots}
                processView={store.processView}
                onEditAndBranch={actions.handleEditAndBranch}
                onForkFromMessage={(id) => forkSessionAtMessage(store, id, showNotice)}
                onQuoteReply={quoteReply}
                onRegenerate={(id) => void handleRegenerate(id)}
                onSwitchVersion={handleSwitchVersion}
                onQuickPrompt={(p) => void sendPrompt(p, undefined, [])}
                onEnableWebAndRetry={enableWebAndRetry}
                onOpenArtifact={workSheet.openArtifact}
                onOpenWorkspaceFile={(path) => {
                  if (!workSheet.openFile(path)) showNotice(tr(store.locale(), "workSheet.onlyChanged"), true);
                }}
                onOpenDeliverables={workSheet.openChanges}
                newestResult={isMobilePlatform() ? newestResult : undefined}
                onCommitResult={workSheet.openCommit}
                forkOriginCount={() => store.activeSession().forkOriginCount}
                activeSourcesMsgId={() => activeSourcesPanel()?.msgId ?? null}
                onToggleSources={toggleSources}
                onCopied={showNotice}
                onOpenModels={() => {
                  store.modelsSubTab.set("cloud");
                  openDrawer("models");
                }}
              />
              <View class="px-3 pb-3 pt-2">
                {renderPhoneAsk()}
                {renderPhoneCopy()}
                {renderComposer("up")}
              </View>
            </View>
          }
        >
          <View class="flex-1 flex-col">
            <WelcomeStage
              t={store.t}
              locale={store.locale}
              isReady={() =>
                Boolean(mobile && store.remoteDesktop()) ||
                (store.routeTarget() === "local" && store.status().state === "online") ||
                (store.routeTarget() === "cloud" &&
                  isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()))
              }
              onOpenModels={() => {
                store.modelsSubTab.set("cloud");
                openDrawer("models");
              }}
              onOpenNetwork={openConnectPage}
            >
              <HomeIntro
                locale={store.locale}
                sessions={store.sessions}
                activity={store.taskActivity}
                titleOf={(s) => titleOf(s, store.t())}
                project={() => folderName(phoneFolder())}
                starters={() => store.t().starterChips}
                onSelect={selectSession}
                onSuggest={(prompt) => {
                  store.draft.set(prompt);
                  focusComposer();
                }}
              />
            </WelcomeStage>
            <If
              when={
                Boolean(mobile && store.remoteDesktop()) ||
                (store.routeTarget() === "local" && store.status().state === "online") ||
                (store.routeTarget() === "cloud" &&
                  isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()))
              }
            >
              <View class="px-3 pb-3 pt-1.5">
                <If when={offlineReason() !== ""}>
                  <ConnectionNote
                    locale={store.locale}
                    text={offlineReason}
                    onRetry={remoteBridge.retryRemoteConnection}
                    inRow
                  />
                </If>
                {renderPhoneAsk()}
                {renderPhoneFolder()}
                {renderComposer("up")}
              </View>
            </If>
          </View>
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
      <WorkSheet
        locale={store.locale}
        sheet={workSheet}
        onNotice={showNotice}
        suggested={() => {
          const { messages } = store.activeSession();
          const at = messages.findIndex((m) => m.id === workSheet.reply()?.messageId);
          return suggestedMessage(messages.slice(0, Math.max(at, 0)).findLast((m) => m.role === "user")?.content);
        }}
        onUndo={(path) => {
          const reply = workSheet.reply();
          if (reply) computer.ask(reply.messageId, { type: "undo_work", ...reply, ...(path ? { path } : {}) });
        }}
        onCommit={(wanted) => {
          const reply = workSheet.reply();
          if (reply) computer.ask(reply.messageId, { type: "commit_work", ...reply, ...wanted });
        }}
        onSendComments={(text) => void sendPrompt(text, store.activeSession().id, [])}
      />
      <TerminalSessions
        locale={store.locale}
        open={terminalListOpen}
        sessions={store.terminalSessions}
        openingId={desktop ? openingTerminalId : computer.openingId}
        onPick={(id) => void openTerminalSession(id)}
        onRetry={openTerminalList}
        onClose={() => terminalListOpen.set(false)}
      />

      {/* Right Workspace & Artifacts Dock (with drag-to-resize divider) */}
      <If when={desktop && store.workspacePanelOpen()}>
        <View
          accessibilityLabel={tr(store.locale(), "desktopShell.resetPaneWidth")}
          tooltip={<Tooltip>{tr(store.locale(), "desktopShell.resetPaneWidth")}</Tooltip>}
          class="w-1.5 h-full items-center justify-center group -ml-1.5"
          style={{ cursor: "col-resize" }}
          onPressDown={(e) => {
            if (e.clickCount >= 2) dockWidth.set(408);
            else startResizeDock(e);
          }}
        >
          <View class="w-0.5 h-16 rounded-full bg-transparent group-hover:bg-foreground/20 transition-colors" />
        </View>
        <WorkspacePanel
          locale={store.locale}
          rootDir={store.openFolder}
          activeTab={store.rightDockTab}
          onSelectTab={(tab) => store.rightDockTab.set(tab)}
          artifact={store.activeArtifact}
          deliverables={activeDeliverables}
          session={store.activeSession}
          onSendComments={(text) => void sendPrompt(text, store.activeSession().id, [])}
          dockWidth={dockWidth}
          previewUrl={previewUrl}
          onOpenPreviewUrl={(url) => previewUrl.set(url)}
          jumpToFile={store.jumpToFile}
          onConsumeJumpToFile={() => store.jumpToFile.set(null)}
          simulatorEnabled={store.simulatorEnabled}
          onToggleSimulator={() => {
            const next = !store.simulatorEnabled();
            store.simulatorEnabled.set(next);
            showNotice(tr(store.locale(), next ? "simulator.enabledNotice" : "simulator.disabledNotice"));
          }}
          onChooseFolder={() => void actions.handleChooseWorkspaceDir()}
          onInsertMention={(fileName, fullPath) => {
            const threadId = store.activeSessionId();
            store.draft.set(store.draft() ? `${store.draft()} @${fileName} ` : `@${fileName} `);
            void mountFileFromPath(fullPath).then((doc) => {
              if (doc) {
                store.attachedDocs.update(
                  (list) => (list.some((d) => d.name === doc.name) ? list : [...list, doc]),
                  threadId,
                );
                showNotice(tr(store.locale(), "a11y.mountedRag", { name: doc.name }));
              } else noticeUnreadFiles([fileName]);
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
          rttMs={store.remoteRttMs}
          lastError={store.remoteLastError}
          waitingTitle={() => {
            const s = waitingThread();
            return s ? titleOf(s, store.t()) : null;
          }}
          modelName={store.remoteModelName}
          autoRoute={store.remoteAutoRoute}
          workspaceDir={store.remoteWorkspaceDir}
          permissionMode={store.remotePermissionMode}
          permissionLocked={store.remotePermissionLocked}
          cliPermission={store.remoteCliPermission}
          onOpenModelPicker={() => remoteModelSheetOpen.set(true)}
          onSetPermission={setRemotePermission}
          autoExpandManual={mobileAutoExpandManualPair}
          onConsumeAutoExpandManual={() => mobileAutoExpandManualPair.set(false)}
          onPairDesktop={(raw) => remoteBridge.pairDesktopFromLink(raw)}
          onPairByPin={(host, pin) => remoteBridge.pairDesktopFromPin(host, pin)}
          onRetryConnection={remoteBridge.retryRemoteConnection}
          onSelectDevice={remoteBridge.selectRemoteDevice}
          onRenameDevice={remoteBridge.renameRemoteDevice}
          onUnpairDevice={remoteBridge.unpairDesktop}
          screenSupported={() => store.remoteHostCapabilities()?.screenCapture !== false}
          onOpenRemoteScreen={() => remoteBridge.remoteScreenOpen.set(true)}
          onShowWaiting={() => {
            const s = waitingThread();
            if (s) selectSession(s.id);
          }}
          onNotice={showNotice}
        />
      </If>

      </View>

      {/* Bottom Desktop Liquid Glass Telemetry Status Strip (hidden cleanly while Settings is open) */}
      <If when={desktop && !store.drawerOpen()}>
        <StatusStrip
          locale={store.locale}
          workspaceDir={store.openFolder}
          runningCount={() => store.runningIds().length}
          contextPercent={store.contextPercent}
          contextLabel={store.contextOccupancyLabel}
          engineOnline={() => store.status().state === "online"}
          isCloudRoute={() => store.routeTarget() === "cloud"}
          modelLabel={store.currentModelDisplay}
          windowOpen={() => mainWindowOpen()}
          onOpenChanges={() =>
            batch(() => {
              store.rightDockTab.set("changes");
              store.workspacePanelOpen.set(true);
            })
          }
          onOpenPreview={() =>
            batch(() => {
              store.rightDockTab.set("preview");
              store.workspacePanelOpen.set(true);
            })
          }
          onOpenTerminal={toggleIntegratedTerminal}
          onOpenSimulator={openSimulatorPanel}
          onOpenModels={() => openDrawer("models")}
          onChooseFolder={() => void actions.handleChooseWorkspaceDir()}
          onCompactContext={() => {
            const s = store.activeSession();
            const shorter = compactSession(s) !== s;
            if (shorter) updateSession(s.id, compactSession);
            showNotice(tr(store.locale(), shorter ? "notices.contextCompacted" : "notices.nothingToCompact"));
          }}
          onNewWindow={openSecondaryWindow}
        />
      </If>

      {/* Settings: sibling of main workbench so hiding workbench gives pure zero-ghosting Liquid Glass */}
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
          onDeleteSessions={deleteSessions}
          showNotice={showNotice}
        />

      <ModalHost
        desktop={desktop}
        isWebSearchOn={isWebSearchOn}
        onToggleWeb={() =>
          void toggleWebSearch().then((isOn) => {
            if (isOn !== null) showNotice(tr(store.locale(), isOn ? "notices.webOn" : "notices.webOff"));
          })
        }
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
        hasTerminal={hasTerminal}
        onOpenTerminal={openTerminalList}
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
          batch(() => {
            store.remoteModelName.set(m.label);
            store.remoteAutoRoute.set(false);
          });
          void selectRemoteDesktopModel(cfg, m.id).catch((err) => {
            batch(() => {
              store.remoteModelName.set(before.name);
              store.remoteAutoRoute.set(before.auto);
            });
            reportRemoteError(err);
          });
        }}
        onClose={() => remoteModelSheetOpen.set(false)}
      />

      {/* Full-window drag capture overlay while resizing Sidebar or Right Dock */}
      <If when={desktop && resizingPane() !== null}>
        <View
          class="absolute inset-0 bg-transparent"
          style={{ zIndex: 90, cursor: "col-resize" }}
          onMouseMove={(e) => {
            const drag = resizingPane();
            if (!drag) return;
            const dx = e.pagePosition.x - drag.startX;
            const winW = windowSize().width || 1120;
            const minCenter = 360;
            if (drag.which === "sidebar") {
              const other = store.workspacePanelOpen() ? dockWidth() : 0;
              const maxSide = Math.max(196, Math.min(360, winW - other - minCenter));
              sidebarWidth.set(Math.max(196, Math.min(maxSide, Math.round(drag.startWidth + dx))));
            } else {
              const other = store.sidebarOpen() ? sidebarWidth() : 0;
              const maxDock = Math.max(320, Math.min(680, winW - other - minCenter));
              dockWidth.set(Math.max(320, Math.min(maxDock, Math.round(drag.startWidth - dx))));
            }
          }}
          onMouseUp={() => {
            resizingPane.set(null);
            persistPaneWidths();
          }}
          onPressUp={() => {
            resizingPane.set(null);
            persistPaneWidths();
          }}
          onMouseLeave={() => {
            resizingPane.set(null);
            persistPaneWidths();
          }}
        />
      </If>

      {/* Native Secondary Multi-Windows (⌘⇧N) */}
      <If when={desktop}>
        <Each of={extraWindows()} key={(w) => w.id}>
          {(win) => (
            <SecondaryChatWindow
              windowId={win().id}
              sessionId={() => win().sessionId}
              store={store}
              turnActions={desktopTurnActions}
              speakingMsgId={speakingMsgId}
              onSelectSession={(nextId) =>
                extraWindows.update((list) =>
                  list.map((w) => (w.id === win().id ? { ...w, sessionId: nextId } : w)),
                )
              }
              onNewSession={() => {
                const s = makeSession();
                const dir = store.workspaceDir();
                if (dir) s.workspaceDir = dir;
                store.sessions.set([s, ...store.sessions()]);
                return s.id;
              }}
              onSendPrompt={(text, threadId) => void sendPrompt(text, threadId, [])}
              onAbort={(threadId) => abortTurn(threadId)}
              onLookAtWork={(sid, mid) => void replyActions.look(sid, mid)}
              onCommitWork={async (sid, mid, wanted) => {
                const { text, isFailure } = await replyActions.commit(sid, mid, wanted);
                showNotice(text, isFailure);
              }}
              onClose={() => {
                const closingSessionId = win().sessionId;
                extraWindows.update((list) => list.filter((w) => w.id !== win().id));
                // Prune auto-created empty thread left behind by closing a secondary window
                const closing = store.sessions().find((s) => s.id === closingSessionId);
                if (
                  closing &&
                  closing.messages.length === 0 &&
                  closing.id !== store.activeSessionId() &&
                  store.sessions().length > 1
                ) {
                  store.sessions.update((all) => all.filter((s) => s.id !== closingSessionId));
                }
              }}
            />
          )}
        </Each>
      </If>
    </View>
  );
}

mount(() =>
  isDesktopPlatform() ? (
    <Window
      id="main"
      open={mainWindowOpen()}
      onClosePress={() => mainWindowOpen.set(false)}
      title="Stoa — AI Workbench"
      titleBar={{ style: "hidden", height: 44 }}
      backdrop="sidebar"
      restoreBounds={true}
      smoothWheel={true}
      defaultSize={{ width: 1120, height: 760 }}
      defaultPosition="center"
    >
      <App />
    </Window>
  ) : (
    <App />
  ),
);
