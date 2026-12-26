import { batch, cleanup, Clipboard, computed, effect, keyboardFrame, mount, safeArea, signal, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import {
  BackHandler,
  Icon as MobileTabIcon,
  isAvailable as isMobileNative,
  TabBar,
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
import { ModalHost } from "./src/components/ModalHost";
import { RemoteModelSheet } from "./src/components/RemoteModelSheet";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { SettingsHost } from "./src/components/SettingsHost";
import { Sidebar } from "./src/components/Sidebar";
import { SourcesDrawer } from "./src/components/SourcesDrawer";
import { TopBar } from "./src/components/TopBar";
import { WelcomeStage } from "./src/components/WelcomeStage";
import { WorkspacePanel } from "./src/components/WorkspacePanel";
import { createEngineActions } from "./src/controllers/engine-actions";
import { registerAppLifecycle } from "./src/controllers/lifecycle-controller";
import { createModalQueues } from "./src/controllers/modal-queues";
import { createRemoteBridgeController } from "./src/controllers/remote-bridge";
import {
  batchDeleteSessionsByIds,
  clearWorkspace,
  forkSessionAtMessage,
  handleDroppedFileUris,
} from "./src/controllers/session-actions";
import { registerGlobalKeymap } from "./src/controllers/shortcuts";
import { dispatchSlashCommand } from "./src/controllers/slash-actions";
import { createTurnController } from "./src/controllers/turn-controller";
import { createVoiceController } from "./src/controllers/voice-controller";
import { registerDesktopBridge } from "./src/desktop-bridge";
import { hapticImpact, hapticNotification, hapticSelection } from "./src/mobile-haptics";
import {
  createRemoteDesktopSession,
  formatDisplayRemoteHost,
  selectRemoteDesktopModel,
  sendRemoteAbort,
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
  pushAppNotification,
  unreadNotificationCount,
} from "./src/notifications";
import {
  compactConversationHistory,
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
import type { ChatMessage, Session } from "./src/types";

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

  effect(() => {
    void hydrateNotifications();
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

  const remoteBridge = createRemoteBridgeController({ store, showNotice });
  const notificationsOpen = signal(false);
  const mobileTab = signal<0 | 1 | 2>(0);
  const mobileSettingsDetailOpen = signal(false);
  const mobileAutoExpandManualPair = signal(false);
  const remoteModelSheetOpen = signal(false);

  const tabBarHidden = () =>
    !mobile ||
    !isMobileNative ||
    keyboardFrame().height > 0 ||
    remoteBridge.remoteScreenOpen() ||
    remoteBridge.deviceSwitcherOpen() ||
    remoteModelSheetOpen() ||
    store.sidebarOpen() ||
    notificationsOpen() ||
    store.searchOpen() ||
    Boolean(store.compareModalPrompt()) ||
    Boolean(store.pendingApproval()) ||
    Boolean(store.pendingAskUser()) ||
    Boolean(store.pendingWebSetup()) ||
    Boolean(activeSourcesPanel()) ||
    (mobileTab() === 2 && mobileSettingsDetailOpen());

  const TAB_CHAT_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  const TAB_REMOTE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>';
  const TAB_SETTINGS_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

  // Android native system back-button stack (Modal -> Detail -> Drawer -> Tab 0 -> Exit)
  effect(() => {
    if (!mobile || !isMobileNative) return;
    const offBack = BackHandler.on("press", () => {
      const pendingAppr = store.pendingApproval();
      if (pendingAppr) {
        pendingAppr.resolve({ decision: "deny" });
        return true;
      }
      const pendingAsk = store.pendingAskUser();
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
      if (mobileTab() === 2 && mobileSettingsDetailOpen()) {
        mobileSettingsDetailOpen.set(false);
        return true;
      }
      if (mobileTab() !== 0) {
        mobileTab.set(0);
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
          mobileTab.set(1);
          mobileSettingsDetailOpen.set(false);
        });
        return;
      }
      batch(() => {
        store.drawerTab.set(tab);
        mobileTab.set(2);
        mobileSettingsDetailOpen.set(tab !== "general");
      });
      return;
    }
    if (store.drawerOpen() && store.drawerTab() === tab) {
      store.drawerOpen.set(false);
    } else {
      batch(() => {
        store.drawerTab.set(tab);
        store.drawerOpen.set(true);
      });
    }
  }

  function updateSession(id: string, fn: (s: Session) => Session) {
    store.sessions.set(store.sessions().map((s) => (s.id === id ? fn(s) : s)));
  }

  const {
    requestToolApproval,
    requestAskUser,
    requestWebSetup,
    clearSessionApprovals,
    cancelPendingPrompts,
  } = createModalQueues(store);

  function deleteSessions(ids: string[]) {
    turns.discardSessions(ids);
    for (const id of ids) clearSessionApprovals(id);
    batchDeleteSessionsByIds(store, ids);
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
        if (cmd.sessionId && store.sessions().some((s) => s.id === cmd.sessionId)) {
          store.activeSessionId.set(cmd.sessionId);
        }
        void sendPrompt(cmd.text, cmd.sessionId, []);
      } else if (cmd.type === "approval") {
        const pending = store.pendingApproval();
        if (pending) {
          pending.resolve({ decision: cmd.decision, feedback: cmd.feedback });
        }
      } else if (cmd.type === "abort") {
        abortActiveTurn();
      } else if (cmd.type === "new_session") {
        openOrCreateEmptyThread(store);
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

  function executeSlashCommand(cmd: SlashCommand, trailingText = "", sessionId?: string) {
    dispatchSlashCommand(cmd, trailingText, {
      store,
      updateSession,
      sendPrompt: (text) => void sendPrompt(text, sessionId),
      openDrawer,
      exportSession: () => void actions.handleExportSession(),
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
    onNotifyIfBackground: (title, body) => actions.notifyIfBackground(title, body),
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

  registerAppLifecycle({
    desktop,
    store,
    mainWindowOpen: () => mainWindowOpen(),
    getLastActivityAt: () => lastActivityAt,
    setIdleUnloadedModelId: (id) => {
      idleUnloadedModelId = id;
    },
    showNotice,
    refreshWorkspaceFiles: (dir) => actions.refreshWorkspaceFiles(dir),
    refreshHealth: () => actions.refreshHealth(),
    refreshModelsAndGgufs: () => actions.refreshModelsAndGgufs(),
    loadMcpRegistry: () => actions.handleLoadMcpRegistry(),
    startModel: (m) => actions.handleStartModel(m),
    autoStartGateway: async () => {
      await actions.startGatewayWithCurrentConfig();
    },
    stopEngine: () => actions.handleStopEngine(),
    sendPrompt: (text) => void sendPrompt(text, undefined, []),
    onPairDeepLink: remoteBridge.pairDesktopFromLink,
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
      openDrawer,
      chooseWorkspaceDir: () => void actions.handleChooseWorkspaceDir(),
      focusComposer,
      deleteActiveSession: () => {
        deleteSessions([store.activeSession().id]);
        showNotice(tr(store.locale(), "notices.deletedThread"));
      },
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
        showNotice(`Mounted ${mounted.length} file(s) from Finder for Local RAG`);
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

  const slashMatches = computed(() => matchSlashCommands(store.draft(), store.customSkills()));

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
          showNotice(`Mounted @${doc.name} for Local RAG`);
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

  const renderComposer = (popoverPlacement: "up" | "down" = "up") => (
    <Composer
      t={store.t}
      locale={store.locale}
      desktop={desktop}
      popoverPlacement={popoverPlacement}
      draft={store.draft}
      onDraftChange={(v) => store.draft.set(v)}
      queuedPrompts={store.queuedPrompts}
      onSteerNow={() => {
        if (store.queuedPrompts().length > 0) abortActiveTurn();
      }}
      onClearQueue={() => turns.clearQueue()}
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
        const isRun = store.routeTarget() === "local" && store.runningModelId() === m.id;
        store.routeTarget.set("local");
        if (!isRun) void actions.handleStartModel(m);
      }}
      onActivateCloudModel={activateCloudModel}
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
            showNotice(`Mounted ${picked.length} local file(s) for RAG`);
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
          void setRemoteDesktopTurnOptions(cfg, { webSearchEnabled: next }).catch(() => undefined);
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
          void setRemoteDesktopTurnOptions(cfg, { enableThinking: next }).catch(() => undefined);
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
      isGenerating={store.isGenerating}
      canSend={store.canSend}
      showDisclaimer={() => !store.isEmptyThread()}
      focusNonce={composerFocusNonce}
      startingModelId={store.busyModelId}
      contextPercent={contextPercent}
      onCompactContext={() => {
        const s = store.activeSession();
        if (s.messages.length > 4) {
          const compacted = compactConversationHistory(s.messages, 2400, 3);
          updateSession(s.id, (cur) => ({ ...cur, messages: compacted, updatedAt: Date.now() }));
          showNotice(tr(store.locale(), "notices.compactedHistory", { count: compacted.length }));
        }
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
        store.rightDockTab.set("files");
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
      isRemoteMode={() => mobile && store.remoteConnected()}
      remoteAutoRoute={store.remoteAutoRoute}
      remoteModelLabel={() =>
        mobile && store.remoteConnected()
          ? store.remoteModelName() || store.remoteAvailableModels().find((m) => m.active)?.label || ""
          : ""
      }
      onOpenRemoteModelSheet={() => {
        hapticSelection();
        remoteModelSheetOpen.set(true);
      }}
      onSend={() => {
        hapticImpact("light");
        void sendPrompt();
      }}
      onStop={() => abortActiveTurn()}
    />
  );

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
          accessibilityLabel="Close sidebar"
          class="absolute inset-0 z-20"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
          onPress={() => store.sidebarOpen.set(false)}
        />
      </If>
      <View
        class={`overflow-hidden flex-row transition-all duration-200 ease-out ${
          mobile
            ? store.sidebarOpen()
              ? "absolute top-0 bottom-0 left-0 z-30 w-72 max-w-xl opacity-100 shadow-2xl"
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
          pendingApproval={() => Boolean(store.pendingApproval())}
          remoteDeviceName={() => (mobile && store.remoteConnected() ? store.remoteDesktop()?.name ?? null : null)}
          remoteModelCount={() => store.remoteAvailableModels().length}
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
            if (mobile && store.remoteConnected()) {
              const cfg = store.remoteDesktop();
              if (cfg) void createRemoteDesktopSession(cfg).catch(() => undefined);
            }
            focusComposer();
          }}
          onSelectSession={(id) => {
            batch(() => {
              if (mobile) store.sidebarOpen.set(false);
              activeSourcesPanel.set(null);
              store.activeSessionId.set(id);
            });
            store.mainView.set("chat");
            const target = store.sessions().find((s) => s.id === id);
            if (target?.unread) {
              updateSession(id, (s) => ({ ...s, unread: false }));
            }
            if (target?.workspaceDir && target.workspaceDir !== store.workspaceDir()) {
              store.workspaceDir.set(target.workspaceDir);
              void actions.refreshWorkspaceFiles(target.workspaceDir);
            }
          }}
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
                paddingBottom:
                  mobile && isMobileNative && !tabBarHidden()
                    ? 0
                    : Math.max(keyboardFrame().height, safeArea().bottom),
              }
            : undefined
        }
        onPanEnd={
          mobile
            ? (e) => {
                if (
                  !e.cancelled &&
                  mobileTab() === 0 &&
                  !store.sidebarOpen() &&
                  !tabBarHidden() &&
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
        <If when={mobile && isMobileNative && mobileTab() === 1}>
          <MobileRemoteHub
            locale={store.locale}
            devices={store.remoteDevices}
            activeDevice={store.remoteDesktop}
            connected={store.remoteConnected}
            lastError={store.remoteLastError}
            customRelayUrl={store.customRelayUrl}
            onSaveCustomRelayUrl={(url) => void actions.handleSaveCustomRelayUrl(url)}
            pendingApproval={() => Boolean(store.pendingApproval())}
            pendingApprovalDetail={() => {
              const p = store.pendingApproval();
              return p ? { toolName: p.req.toolName, summary: p.req.summary } : null;
            }}
            modelName={store.remoteModelName}
            autoRoute={store.remoteAutoRoute}
            availableModelCount={() => store.remoteAvailableModels().length}
            providerHealth={store.remoteProviderHealth}
            dailyUsage={store.remoteDailyUsage}
            workspaceDir={store.remoteWorkspaceDir}
            permissionMode={store.remotePermissionMode}
            engineRssMb={store.remoteEngineRssMb}
            contextLabel={store.remoteContextLabel}
            mcpCount={store.remoteMcpCount}
            rttMs={store.remoteRttMs}
            isGenerating={store.isGenerating}
            activeToolLabel={store.remoteActiveToolLabel}
            sessionCount={() => store.sessions().length}
            onOpenModelPicker={() => remoteModelSheetOpen.set(true)}
            onToggleAutoRoute={() => {
              const cfg = store.remoteDesktop();
              if (!cfg) return;
              const next = !store.remoteAutoRoute();
              store.remoteAutoRoute.set(next);
              void setRemoteDesktopAutoRoute(cfg, next).catch(() => undefined);
              showNotice(
                tr(
                  store.locale(),
                  next ? "mobileHub.autoRouteEnabledNotice" : "mobileHub.autoRouteDisabledNotice",
                ),
              );
            }}
            onCyclePermission={() => {
              const cfg = store.remoteDesktop();
              if (!cfg) return;
              const cur = store.remotePermissionMode();
              const next: "readonly" | "ask" | "auto" =
                cur === "ask" ? "auto" : cur === "auto" ? "readonly" : "ask";
              store.remotePermissionMode.set(next);
              void setRemoteDesktopPermission(cfg, next).catch(() => undefined);
              showNotice(
                tr(store.locale(), "mobileHub.permissionSwitched", {
                  mode: tr(
                    store.locale(),
                    next === "auto"
                      ? "mobileHub.permAuto"
                      : next === "readonly"
                        ? "mobileHub.permReadonly"
                        : "mobileHub.permAsk",
                  ),
                }),
              );
            }}
            onStopGeneration={() => {
              const cfg = store.remoteDesktop();
              if (cfg) void sendRemoteAbort(cfg).catch(() => undefined);
            }}
            autoExpandManual={mobileAutoExpandManualPair}
            onConsumeAutoExpandManual={() => mobileAutoExpandManualPair.set(false)}
            onPairDesktop={(raw) => {
              if (remoteBridge.pairDesktopFromLink(raw)) {
                hapticNotification("success");
              }
            }}
            onPairByRelayCode={async (code, relayUrl) => {
              const ok = await remoteBridge.pairDesktopFromRelayCode(code, relayUrl);
              if (ok) hapticNotification("success");
              return ok;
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
            onOpenDeviceSwitcher={remoteBridge.openDeviceSwitcher}
            onGoToChat={() => mobileTab.set(0)}
            onNotice={showNotice}
          />
        </If>

        <If when={mobile && isMobileNative && mobileTab() === 2}>
          <SettingsHost
            embedded
            mobileDetailOpen={mobileSettingsDetailOpen}
            onSetMobileDetailOpen={(v) => mobileSettingsDetailOpen.set(v)}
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
        </If>

        <If when={!mobile || !isMobileNative || mobileTab() === 0}>
        <TopBar
          t={store.t}
          locale={store.locale}
          desktop={desktop}
          sidebarOpen={store.sidebarOpen}
          isEmptyThread={store.isEmptyThread}
          sessionTitle={() => store.activeSession().title}
          isGenerating={store.isGenerating}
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
          onOpenDeviceSwitcher={remoteBridge.openDeviceSwitcher}
          onOpenRemoteScreen={() => remoteBridge.remoteScreenOpen.set(true)}
          onToggleSidebar={() => store.sidebarOpen.update((v) => !v)}
          onOpenModels={() => {
            if (!desktop) store.modelsSubTab.set("cloud");
            openDrawer("models");
          }}
          onOpenNetwork={() => openDrawer("network")}
          onOpenAdvanced={() => {
            const cur = store.activeSession();
            if (cur.messages.length > 4) {
              const compacted = compactConversationHistory(cur.messages, 1000, 4);
              updateSession(cur.id, (s) => ({ ...s, messages: compacted }));
              showNotice(tr(store.locale(), "notices.compactedHistory", { count: compacted.length }));
            } else {
              openDrawer("advanced");
            }
          }}
          onToggleWorkspacePanel={() => store.workspacePanelOpen.update((v) => !v)}
          mainView={store.mainView}
          onNewThread={() => {
            activeSourcesPanel.set(null);
            openOrCreateEmptyThread(store);
            if (mobile && store.remoteConnected()) {
              const cfg = store.remoteDesktop();
              if (cfg) void createRemoteDesktopSession(cfg).catch(() => undefined);
            }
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
          onOpenSettings={() => openDrawer("general")}
        />

        {/* Mobile Offline Reconnect Banner when paired Desktop is unreachable */}
        <If when={mobile && Boolean(store.remoteDesktop()) && !store.remoteConnected()}>
          <View class="px-3 py-2 border-b border-amber-500/30 bg-amber-500/10 flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <View class="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
              <Text class="text-xs font-medium text-foreground shrink" style={{ numberOfLines: 1 }}>
                {tr(store.locale(), "mobileHub.desktopOfflineBar", {
                  name: store.remoteDesktop()?.name ?? "Desktop",
                })}
              </Text>
            </View>
            <View
              role="button"
              class="h-8 px-3 rounded-full bg-amber-500/20 border border-amber-500/40 items-center justify-center active:scale-95 shrink-0"
              onPress={() => {
                hapticSelection();
                remoteBridge.retryRemoteConnection();
              }}
            >
              <Text class="text-xs font-semibold text-foreground">
                {tr(store.locale(), "mobileNav.retryNowBtn")}
              </Text>
            </View>
          </View>
        </If>

        {/* P0 Mobile Connected Context Strip: Workspace + Live Tool Activity + Remote Permission */}
        <If when={mobile && store.remoteConnected()}>
          <View class="px-3 py-1.5 border-b border-border/40 bg-background flex-row items-center justify-between gap-2">
            <View
              role="button"
              class="flex-row items-center gap-1.5 flex-1 min-w-0 active:opacity-75"
              onPress={() => {
                hapticSelection();
                const full = store.remoteWorkspaceDir().trim();
                showNotice(full || tr(store.locale(), "mobileHub.noWorkspace"));
              }}
            >
              <Icon name="folder" size={12} tone="muted" />
              <Text class="text-xs text-muted-foreground shrink" style={{ numberOfLines: 1 }}>
                {(() => {
                  const raw = store.remoteWorkspaceDir().trim().replace(/[\\/]+$/, "");
                  if (!raw) return tr(store.locale(), "mobileHub.noWorkspace");
                  const parts = raw.split(/[\\/]/);
                  return parts[parts.length - 1] || raw;
                })()}
              </Text>
              <If when={store.isGenerating()}>
                <View class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0 ml-1" />
                <Text class="text-xs font-medium text-emerald-500 shrink" style={{ numberOfLines: 1 }}>
                  {(() => {
                    const tool = store.remoteActiveToolLabel().trim();
                    if (tool === "thinking") return tr(store.locale(), "mobileHub.statusThinking");
                    if (tool) return tr(store.locale(), "mobileHub.statusTool", { tool });
                    return tr(store.locale(), "mobileHub.statusGenerating");
                  })()}
                </Text>
              </If>
            </View>

            <View class="flex-row items-center gap-1.5 shrink-0">
              <If when={store.isGenerating()}>
                <View
                  role="button"
                  class="h-8 px-2.5 rounded-full bg-destructive/15 border border-destructive/30 items-center justify-center active:scale-95"
                  onPress={() => {
                    hapticImpact("medium");
                    const cfg = store.remoteDesktop();
                    if (cfg) void sendRemoteAbort(cfg).catch(() => undefined);
                  }}
                >
                  <Text class="text-xs font-medium text-destructive">
                    {tr(store.locale(), "mobileHub.stopBtn")}
                  </Text>
                </View>
              </If>
              <View
                role="button"
                class="h-8 px-2.5 rounded-full bg-secondary/80 border border-border/60 flex-row items-center gap-1.5 active:scale-95"
                onPress={() => {
                  hapticSelection();
                  const cfg = store.remoteDesktop();
                  if (!cfg) return;
                  const cur = store.remotePermissionMode();
                  const next: "readonly" | "ask" | "auto" =
                    cur === "ask" ? "auto" : cur === "auto" ? "readonly" : "ask";
                  store.remotePermissionMode.set(next);
                  void setRemoteDesktopPermission(cfg, next).catch(() => undefined);
                  showNotice(
                    tr(store.locale(), "mobileHub.permissionSwitched", {
                      mode: tr(
                        store.locale(),
                        next === "auto"
                          ? "mobileHub.permAuto"
                          : next === "readonly"
                            ? "mobileHub.permReadonly"
                            : "mobileHub.permAsk",
                      ),
                    }),
                  );
                }}
              >
                <View
                  class={`w-1.5 h-1.5 rounded-full ${
                    store.remotePermissionMode() === "auto"
                      ? "bg-emerald-500"
                      : store.remotePermissionMode() === "readonly"
                        ? "bg-muted-foreground"
                        : "bg-amber-500"
                  }`}
                />
                <Text class="text-xs text-muted-foreground">
                  {tr(
                    store.locale(),
                    store.remotePermissionMode() === "auto"
                      ? "mobileHub.permAuto"
                      : store.remotePermissionMode() === "readonly"
                        ? "mobileHub.permReadonly"
                        : "mobileHub.permAsk",
                  )}
                </Text>
              </View>
            </View>
          </View>
        </If>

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
                    messages={() => store.activeSession().messages}
                    streamingOverlay={store.streamingOverlay}
                    isGenerating={store.isGenerating}
                    progressDots={store.progressDots}
                    expandedThinking={store.expandedThinking}
                    onToggleThinkingCard={(id) =>
                      store.expandedThinking.update((prev) => ({ ...prev, [id]: !prev[id] }))
                    }
                    onEditAndBranch={actions.handleEditAndBranch}
                    onForkFromMessage={(id) => forkSessionAtMessage(store, id, showNotice)}
                    onQuoteReply={(rawText) => {
                      const clean = rawText
                        .replace(/\s+/g, " ")
                        .trim()
                        .slice(0, 220);
                      if (!clean) return;
                      const quote = `> ${clean}${rawText.trim().length > 220 ? "…" : ""}\n\n`;
                      store.draft.set(store.draft() ? `${quote}${store.draft()}` : quote);
                      focusComposer();
                    }}
                    onRegenerate={(id) => void handleRegenerate(id)}
                    onSwitchVersion={handleSwitchVersion}
                    onQuickPrompt={(p) => void sendPrompt(p)}
                    onEnableWebAndRetry={(p) => {
                      store.webSearchEnabled.set(true);
                      void sendPrompt(p);
                    }}
                    onOpenArtifact={(art) => {
                      store.activeArtifact.set(art);
                      store.rightDockTab.set("artifact");
                      store.workspacePanelOpen.set(true);
                    }}
                    onOpenWorkspaceFile={(filePath, line) => {
                      store.jumpToFile.set({ path: filePath, line });
                      store.rightDockTab.set("files");
                      store.workspacePanelOpen.set(true);
                    }}
                    onOpenDeliverables={() => {
                      store.rightDockTab.set("changes");
                      store.workspacePanelOpen.set(true);
                    }}
                    forkOriginCount={() => store.activeSession().forkOriginCount}
                    speakingMsgId={speakingMsgId}
                    onToggleSpeak={desktop ? handleToggleSpeak : undefined}
                    activeSourcesMsgId={() => activeSourcesPanel()?.msgId ?? null}
                    onToggleSources={(msgId, sources) => {
                      if (activeSourcesPanel()?.msgId === msgId) {
                        activeSourcesPanel.set(null);
                      } else {
                        store.workspacePanelOpen.set(false);
                        lastSourcesSnapshot.set(sources);
                        activeSourcesPanel.set({ msgId, sources });
                      }
                    }}
                    onCopied={showNotice}
                  />
                  <View class={desktop ? "px-6 pb-5 pt-2" : "px-3 pb-3 pt-2"}>{renderComposer("up")}</View>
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
                    return tr(store.locale(), web ? "web.welcomeSetupKey" : "a11y.chooseModelOrCloud");
                  }}
                  onOpenModels={() => {
                    if (!desktop) store.modelsSubTab.set("cloud");
                    openDrawer("models");
                  }}
                  onOpenNetwork={() => {
                    openDrawer("network");
                  }}
                  onPastePairDesktop={() => {
                    void Clipboard.readText().then((raw) => {
                      const trimmed = (raw ?? "").trim();
                      if (!trimmed) {
                        showNotice(tr(store.locale(), "settings.clipboardEmpty"));
                        return;
                      }
                      remoteBridge.pairDesktopFromLink(trimmed);
                    });
                  }}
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
                  <View class="px-3 pb-3 pt-1.5">{renderComposer("up")}</View>
                </If>
              </View>
            </If>
          }
        >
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
                list.map((tk) => (tk.id === id ? { ...tk, enabled: !tk.enabled } : tk)),
              )
            }
            onRunTaskNow={(tk) => {
              store.scheduledTasks.update((list) =>
                list.map((item) =>
                  item.id === tk.id ? { ...item, lastRunAt: Date.now() } : item,
                ),
              );
              const s = makeSession(`[Task] ${tk.title}`);
              store.sessions.set([s, ...store.sessions()]);
              store.activeSessionId.set(s.id);
              store.mainView.set("chat");
              void sendPrompt(tk.prompt);
            }}
            onDeleteTask={(id) =>
              store.scheduledTasks.update((list) => list.filter((tk) => tk.id !== id))
            }
            onBackToChat={() => store.mainView.set("chat")}
          />
        </If>
        </If>

        {/* Native OS Bottom TabBar on Mobile (iOS UITabBar / Android Material 3 Expressive) */}
        <If when={mobile && isMobileNative}>
          <TabBar
            class="bg-sidebar border-t border-sidebar-border"
            selectedIndex={mobileTab()}
            hidden={tabBarHidden()}
            items={[
              {
                title: tr(store.locale(), "mobileNav.tabChat"),
                icon: <MobileTabIcon symbol="bubble.left" svg={TAB_CHAT_SVG} />,
              },
              {
                title: tr(store.locale(), "mobileNav.tabRemote"),
                icon: <MobileTabIcon symbol="desktopcomputer" svg={TAB_REMOTE_SVG} />,
                badge: store.pendingApproval() ? "1" : null,
              },
              {
                title: tr(store.locale(), "mobileNav.tabSettings"),
                icon: <MobileTabIcon symbol="gearshape" svg={TAB_SETTINGS_SVG} />,
              },
            ]}
            onChange={(e) => {
              const next = e.index as 0 | 1 | 2;
              if (next === mobileTab()) return;
              hapticSelection();
              batch(() => {
                mobileTab.set(next);
                if (next !== 2) mobileSettingsDetailOpen.set(false);
              });
            }}
          />
        </If>
      </View>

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

      {/* 2-Column Settings Sheet (Desktop / Web / non-native fallback) */}
      <If when={!mobile || !isMobileNative}>
        <SettingsHost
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
      </If>

      <ModalHost
        desktop={desktop}
        store={store}
        remoteBridge={remoteBridge}
        notificationsOpen={notificationsOpen}
        setNotificationsOpen={(v) => notificationsOpen.set(v)}
        openDrawer={openDrawer}
        focusComposer={focusComposer}
        updateSession={updateSession}
        showNotice={showNotice}
      />

      <RemoteModelSheet
        open={remoteModelSheetOpen}
        locale={store.locale}
        desktopName={() => store.remoteDesktop()?.name ?? "Desktop"}
        autoRoute={store.remoteAutoRoute}
        onToggleAutoRoute={() => {
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          const next = !store.remoteAutoRoute();
          store.remoteAutoRoute.set(next);
          void setRemoteDesktopAutoRoute(cfg, next).catch(() => undefined);
          showNotice(
            tr(
              store.locale(),
              next ? "mobileHub.autoRouteEnabledNotice" : "mobileHub.autoRouteDisabledNotice",
            ),
          );
        }}
        models={store.remoteAvailableModels}
        onSelectModel={(m) => {
          remoteModelSheetOpen.set(false);
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          store.remoteModelName.set(m.label);
          void selectRemoteDesktopModel(cfg, m.id).catch(() => undefined);
          showNotice(tr(store.locale(), "remote.switchedDesktopModel", { model: m.label }));
        }}
        onNewThreadWithModel={(m) => {
          remoteModelSheetOpen.set(false);
          const cfg = store.remoteDesktop();
          if (!cfg) return;
          store.remoteModelName.set(m.label);
          openOrCreateEmptyThread(store);
          void selectRemoteDesktopModel(cfg, m.id)
            .then(() => createRemoteDesktopSession(cfg))
            .catch(() => undefined);
          showNotice(tr(store.locale(), "remote.newThreadWithModelNotice", { model: m.label }));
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
