import { batch, cleanup, computed, effect, keyboardFrame, mount, safeArea, Scroll, signal, Text, View } from "nsh";
import { Link } from "nsh/base";
import { Application, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import { restoreKvSlot, saveKvSlot } from "./src/client";
import {
  CLOUD_PROVIDERS,
  detectCloudProvider,
  isCloudConfigReady,
  type CloudProviderId,
} from "./src/cloud-presets";
import { matchSlashCommands, type SlashCommand } from "./src/commands";
import { ApprovalModal } from "./src/components/ApprovalModal";
import { AskUserModal } from "./src/components/AskUserModal";
import { CommandPalette } from "./src/components/CommandPalette";
import { CompareModal, type CompareModelOption } from "./src/components/CompareModal";
import { Composer } from "./src/components/Composer";
import { EngineDrawer, type SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList } from "./src/components/MessageList";
import { RemoteScreenModal } from "./src/components/RemoteScreenModal";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { Sidebar } from "./src/components/Sidebar";
import { TopBar } from "./src/components/TopBar";
import { WebSetupModal, type WebSetupDecision } from "./src/components/WebSetupModal";
import { WelcomeStage } from "./src/components/WelcomeStage";
import { WorkspacePanel } from "./src/components/WorkspacePanel";
import { createEngineActions } from "./src/controllers/engine-actions";
import { registerAppLifecycle } from "./src/controllers/lifecycle-controller";
import {
  batchDeleteSessionsByIds,
  deleteSessionById,
  handleDroppedFileUris,
} from "./src/controllers/session-actions";
import { registerGlobalKeymap } from "./src/controllers/shortcuts";
import { dispatchSlashCommand } from "./src/controllers/slash-actions";
import { createTurnController } from "./src/controllers/turn-controller";
import { createVoiceController } from "./src/controllers/voice-controller";
import { registerDesktopBridge } from "./src/desktop-bridge";
import { cancelActiveDownload, type SpecMode } from "./src/engine";
import type { ContextMode } from "./src/fit";
import { connectGoogleGmailOneClick, disconnectGoogleGmail } from "./src/gmail";
import type { ApprovalOutcome, ApprovalRequest } from "./src/harness";
import {
  fetchRemoteDesktopStatus,
  formatDisplayRemoteHost,
  parsePairingLink,
  saveRemoteDevices,
} from "./src/remote-client";
import { tr } from "./src/i18n";
import {
  isImageFilePath,
  loadImageFromPath,
  pasteClipboardImage,
  pickLocalImages,
} from "./src/images";
import {
  saveCloudApiKeySecure,
  saveSearchApiKeySecure,
} from "./src/keychain";
import type { ModelSpec } from "./src/models";
import {
  detectPlatform,
  isDesktopPlatform,
  isMobilePlatform,
  quickAskShortcutLabel,
} from "./src/platform";
import { QuickAskPanel } from "./src/QuickAsk";
import {
  compactConversationHistory,
  mountFileFromPath,
  pickLocalDocuments,
  type AttachedDocument,
} from "./src/rag";
import {
  createAppStore,
  makeSession,
  nextId,
  openOrCreateEmptyThread,
} from "./src/store/useAppStore";
import { syncSystemBars } from "./src/system-bar";
import { applyThemePreference } from "./src/theme";
import type { ChatMessage, ImageAttachment, MessageVersion, Session } from "./src/types";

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
  const sessionApprovedTools = new Set<string>();

  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  function showNotice(msg: string) {
    store.notice.set(msg);
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (store.notice() === msg) store.notice.set("");
      noticeTimer = null;
    }, 3500);
  }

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

  const remoteScreenOpen = signal(false);
  const deviceSwitcherOpen = signal(false);
  const deviceOnlineMap = signal<Record<string, boolean>>({});

  const openDeviceSwitcher = () => {
    deviceSwitcherOpen.set(true);
    const list = store.remoteDevices();
    // On-demand lightweight status probe only when switcher sheet opens
    for (const dev of list) {
      void fetchRemoteDesktopStatus(dev)
        .then((res) => {
          deviceOnlineMap.update((m) => ({ ...m, [dev.id]: Boolean(res.ok) }));
        })
        .catch(() => {
          deviceOnlineMap.update((m) => ({ ...m, [dev.id]: false }));
        });
    }
  };

  const selectRemoteDevice = (id: string) => {
    const list = store.remoteDevices();
    const target = list.find((d) => d.id === id);
    if (!target) return;
    store.activeRemoteDeviceId.set(target.id);
    store.remoteConnected.set(false);
    void saveRemoteDevices(list, target.id);
    deviceSwitcherOpen.set(false);
    showNotice(
      store.locale() === "zh"
        ? `已切换到桌面端：${target.name}`
        : `Switched desktop to ${target.name}`,
    );
  };

  function openDrawer(tab: SettingsTab) {
    if (store.drawerOpen() && store.drawerTab() === tab) {
      store.drawerOpen.set(false);
    } else {
      store.drawerTab.set(tab);
      store.drawerOpen.set(true);
    }
  }

  function updateSession(id: string, fn: (s: Session) => Session) {
    store.sessions.set(store.sessions().map((s) => (s.id === id ? fn(s) : s)));
  }

  const approvalQueue: Array<{ req: ApprovalRequest; resolve: (o: ApprovalOutcome) => void }> = [];
  const pumpApprovalQueue = () => {
    if (store.pendingApproval() || approvalQueue.length === 0) return;
    const next = approvalQueue.shift()!;
    store.pendingApproval.set({
      req: next.req,
      resolve: (outcome) => {
        store.pendingApproval.set(null);
        if (outcome.decision === "allow-session" && next.req.scopeKey && next.req.riskLevel !== "high") {
          sessionApprovedTools.add(next.req.scopeKey);
        }
        next.resolve(outcome);
        pumpApprovalQueue();
      },
    });
  };

  function requestToolApproval(req: ApprovalRequest): Promise<ApprovalOutcome> {
    if (req.scopeKey && req.riskLevel !== "high" && sessionApprovedTools.has(req.scopeKey)) {
      return Promise.resolve({ decision: "allow-session" });
    }
    return new Promise<ApprovalOutcome>((resolve) => {
      approvalQueue.push({ req, resolve });
      pumpApprovalQueue();
    });
  }

  const askUserQueue: Array<{ question: string; options: string[]; resolve: (a: string) => void }> = [];
  const pumpAskUserQueue = () => {
    if (store.pendingAskUser() || askUserQueue.length === 0) return;
    const next = askUserQueue.shift()!;
    store.pendingAskUser.set({
      question: next.question,
      options: next.options,
      resolve: (answer) => {
        store.pendingAskUser.set(null);
        next.resolve(answer);
        pumpAskUserQueue();
      },
    });
  };

  function requestAskUser(question: string, options: string[]): Promise<string> {
    return new Promise<string>((resolve) => {
      askUserQueue.push({ question, options, resolve });
      pumpAskUserQueue();
    });
  }

  const webSetupQueue: Array<{ query: string; resolve: (d: WebSetupDecision) => void }> = [];
  const pumpWebSetupQueue = () => {
    if (store.pendingWebSetup() || webSetupQueue.length === 0) return;
    const next = webSetupQueue.shift()!;
    store.pendingWebSetup.set({
      query: next.query,
      resolve: (decision) => {
        store.pendingWebSetup.set(null);
        next.resolve(decision);
        pumpWebSetupQueue();
      },
    });
  };

  function requestWebSetup(query: string): Promise<WebSetupDecision> {
    return new Promise<WebSetupDecision>((resolve) => {
      webSetupQueue.push({ query, resolve });
      pumpWebSetupQueue();
    });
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
        void sendPrompt(cmd.text, cmd.sessionId);
      } else if (cmd.type === "approval") {
        const pending = store.pendingApproval();
        if (pending) {
          pending.resolve({ decision: cmd.decision, feedback: cmd.feedback });
        }
      } else if (cmd.type === "abort") {
        abortActiveTurn();
      }
    },
  });

  function executeSlashCommand(cmd: SlashCommand, trailingText = "") {
    dispatchSlashCommand(cmd, trailingText, {
      store,
      updateSession,
      sendPrompt: (text) => void sendPrompt(text),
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
    stopEngine: () => actions.handleStopEngine(),
    sendPrompt: (text) => void sendPrompt(text),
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
          showNotice(ok ? "Saved KV slot to SSD" : "KV slot save failed"),
        );
      },
      onLoadKv: () => {
        void restoreKvSlot(store.baseUrl(), "stoa-slot.bin").then((ok) =>
          showNotice(ok ? "Restored KV slot from SSD" : "KV slot restore failed"),
        );
      },
      onToggleGateway: () => void actions.handleToggleGateway(),
      onStopEngine: actions.handleStopEngine,
      onCheckUpdates: () => {
        void promptForUpdate().then(() => showNotice(tr(store.locale(), "notices.checkedUpdates")));
      },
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
      store,
      openDrawer,
      chooseWorkspaceDir: () => void actions.handleChooseWorkspaceDir(),
      focusComposer,
      deleteActiveSession: () => {
        deleteSessionById(store, store.activeSession().id);
        showNotice(tr(store.locale(), "notices.deletedThread"));
      },
      showNotice,
      abortGeneration: () => abortActiveTurn(),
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
      onClearQueue={() => store.queuedPrompts.set([])}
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
        store.drawerTab.set("models");
        store.drawerOpen.set(true);
      }}
      workspaceDir={store.workspaceDir}
      workspaceFiles={store.workspaceFiles}
      onChooseWorkspaceDir={() => void actions.handleChooseWorkspaceDir()}
      onClearWorkspaceDir={() => {
        store.workspaceDir.set("");
        store.workspaceFiles.set([]);
        updateSession(store.activeSessionId(), (s) => ({ ...s, workspaceDir: undefined }));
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
      webSearchEnabled={store.webSearchEnabled}
      onToggleWebSearch={() => store.webSearchEnabled.update((v) => !v)}
      enableThinking={store.enableThinking}
      onToggleThinking={() => store.enableThinking.update((v) => !v)}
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
      onSend={() => void sendPrompt()}
      onStop={() => abortActiveTurn()}
    />
  );

  return (
    <View
      class="flex-1 flex-row bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] relative"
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
              ? "absolute top-0 bottom-0 left-0 z-30 w-60 opacity-100 shadow-2xl"
              : "w-0 opacity-0"
            : store.sidebarOpen()
              ? "w-60 opacity-100"
              : "w-0 opacity-0"
        }`}
      >
        <Sidebar
          t={store.t}
          locale={store.locale}
          sessions={store.sessions}
          activeSessionId={store.activeSessionId}
          generatingSessionId={store.generatingSessionId}
          pendingApproval={() => Boolean(store.pendingApproval())}
          onOpenSearch={() => store.searchOpen.set(true)}
          onNewThread={() => {
            openOrCreateEmptyThread(store);
            focusComposer();
          }}
          onSelectSession={(id) => {
            store.activeSessionId.set(id);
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
          onDeleteSession={(id) => deleteSessionById(store, id)}
          onBatchDeleteSessions={(ids) => batchDeleteSessionsByIds(store, ids)}
          onRenameSession={(id, title) =>
            updateSession(id, (s) => ({ ...s, title, updatedAt: Date.now() }))
          }
          onTogglePinSession={(id) =>
            updateSession(id, (s) => ({ ...s, pinned: !s.pinned }))
          }
          onExportSession={(id) => void actions.handleExportSession(id)}
          mainView={store.mainView}
          scheduledCount={() => store.scheduledTasks().filter((tk) => tk.enabled).length}
          onOpenScheduled={() =>
            store.mainView.set(store.mainView() === "scheduled" ? "chat" : "scheduled")
          }
          onOpenSettings={() => openDrawer("general")}
        />
      </View>

      {/* Main Column */}
      <View
        class="flex-1 flex-col min-w-0 bg-background relative"
        style={!desktop ? { paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom) } : undefined}
      >
        <TopBar
          t={store.t}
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
          onOpenDeviceSwitcher={openDeviceSwitcher}
          onOpenRemoteScreen={() => remoteScreenOpen.set(true)}
          onToggleSidebar={() => store.sidebarOpen.update((v) => !v)}
          onOpenModels={() => openDrawer("models")}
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
                    onRegenerate={(id) => void handleRegenerate(id)}
                    onSwitchVersion={handleSwitchVersion}
                    onQuickPrompt={(p) => void sendPrompt(p)}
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
              <WelcomeStage
                t={store.t}
                desktop={desktop}
                isReady={() =>
                  (store.routeTarget() === "local" && store.status().state === "online") ||
                  (store.routeTarget() === "cloud" &&
                    isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()))
                }
                readinessLabel={() => {
                  const ready =
                    (store.routeTarget() === "local" && store.status().state === "online") ||
                    (store.routeTarget() === "cloud" &&
                      isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls()));
                  if (ready) {
                    const modeTag = store.routeTarget() === "cloud" ? "Cloud" : "Local";
                    return `${modeTag} · ${store.currentModelDisplay()}`;
                  }
                  return store.locale() === "zh"
                    ? "选择本地模型或连接云端 API"
                    : "Choose a local model or connect Cloud";
                }}
                onOpenModels={() => openDrawer("models")}
                onSelectStarter={(prompt) => {
                  if (prompt.endsWith("\n\n")) {
                    store.draft.set(prompt);
                    focusComposer();
                  } else {
                    void sendPrompt(prompt);
                  }
                }}
              >
                {renderComposer("down")}
              </WelcomeStage>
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
      </View>

      {/* Full-Height Symmetrical Right Sources Column (smooth width + opacity slide, zero text squish) */}
      <View
        class={`overflow-hidden flex-row transition-all duration-200 ease-out ${
          Boolean(activeSourcesPanel()) && !store.workspacePanelOpen()
            ? "w-72 opacity-100"
            : "w-0 opacity-0"
        }`}
      >
        <View class="w-72 shrink-0 bg-sidebar border-l border-sidebar-border flex-col">
          <View class="px-4 pt-2.5 pb-1.5">
            <View class="h-8 flex-row items-center justify-between">
              <View class="flex-row items-center gap-2">
                <Icon name="book-open" size={13} tone="muted" />
                <Text class="text-sm font-medium text-sidebar-foreground">
                  {tr(store.locale(), "tools.sourcesCount", {
                    count: (activeSourcesPanel()?.sources ?? lastSourcesSnapshot()).length,
                  })}
                </Text>
              </View>
              <View
                role="button"
                accessibilityLabel="Close sources"
                class="w-7 h-7 -mr-1.5 rounded-lg items-center justify-center hover:bg-sidebar-accent transition-colors"
                onPress={() => activeSourcesPanel.set(null)}
              >
                <Text class="text-sm text-muted-foreground">×</Text>
              </View>
            </View>
          </View>
          <Scroll class="flex-1" contentClass="px-2 pt-1 pb-4">
            <View class="flex-col gap-1">
              <Each of={activeSourcesPanel()?.sources ?? lastSourcesSnapshot()} key={(s) => s.url}>
                {(src, idx) => {
                  const host = () => {
                    try {
                      return new URL(src().url).hostname.replace(/^www\./, "");
                    } catch {
                      return "web";
                    }
                  };
                  return (
                    <Link
                      href={src().url || null}
                      class="px-2 py-2.5 rounded-xl hover:bg-sidebar-accent flex-col gap-1 transition-colors"
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-xs text-muted-foreground">
                          {idx() + 1}. {host()}
                        </Text>
                        <Text class="text-xs text-muted-foreground">↗</Text>
                      </View>
                      <Text
                        class="text-xs text-sidebar-foreground leading-5"
                        style={{ numberOfLines: 2 }}
                      >
                        {src().title}
                      </Text>
                    </Link>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </View>
      </View>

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
          onAttachFile={(fullPath) => {
            void mountFileFromPath(fullPath).then((doc) => {
              if (doc) {
                store.attachedDocs.update((list) =>
                  list.some((d) => d.name === doc.name) ? list : [...list, doc],
                );
                showNotice(`Mounted ${doc.name} for Local RAG`);
              }
            });
          }}
          onInsertMention={(fileName, fullPath) => {
            store.draft.set(store.draft() ? `${store.draft()} @${fileName} ` : `@${fileName} `);
            void mountFileFromPath(fullPath).then((doc) => {
              if (doc) {
                store.attachedDocs.update((list) =>
                  list.some((d) => d.name === doc.name) ? list : [...list, doc],
                );
                showNotice(`Mounted @${doc.name} for Local RAG`);
              }
            });
          }}
          onNotice={showNotice}
          onClose={() => store.workspacePanelOpen.set(false)}
        />
      </If>

      {/* 2-Column Settings Sheet */}
      <If when={store.drawerOpen()}>
        <EngineDrawer
          t={store.t}
          locale={store.locale}
          desktop={desktop}
          isMac={platform === "macos"}
          shortcutLabel={shortcutLabel}
          activeTab={store.drawerTab}
          onSelectTab={(tab) => store.drawerTab.set(tab)}
          themePref={store.themePref}
          onSetTheme={(pref) => {
            store.themePref.set(pref);
            applyThemePreference(pref);
          }}
          onSetLocale={(loc) => store.locale.set(loc)}
          onExportMarkdown={() => void actions.handleExportSession()}
          onOpenQuickAsk={() => store.quickAskOpen.set(true)}
          routeTarget={store.routeTarget}
          onSetRouteTarget={(target) => store.routeTarget.set(target)}
          hardware={store.hardware}
          cachedModels={store.cachedModels}
          externalGgufs={store.externalGgufs}
          onScanExternalGgufs={() => {
            void actions.refreshModelsAndGgufs().then(() =>
              showNotice(`Found ${store.externalGgufs().length} local GGUFs across caches`),
            );
          }}
          runningModelId={store.runningModelId}
          busyModelId={store.busyModelId}
          engineLog={store.engineLog}
          onStartModel={(m) => void actions.handleStartModel(m)}
          onStopEngine={actions.handleStopEngine}
          onDownloadModel={(m) => void actions.handleDownloadModel(m)}
          downloadProgress={store.downloadProgress}
          onCancelDownload={() => {
            cancelActiveDownload();
            store.downloadProgress.set(null);
            showNotice(tr(store.locale(), "notices.downloadCancelled"));
          }}
          customModels={store.customModels}
          onImportLocalGguf={() => void actions.handleImportLocalGguf()}
          engineRssMb={store.engineRssMb}
          activePresetId={store.activePresetId}
          onSelectPreset={actions.handleSelectPreset}
          customSystemPrompt={store.customSystemPrompt}
          onCustomSystemPromptChange={(v) => store.customSystemPrompt.set(v)}
          workspaceDir={store.workspaceDir}
          onChooseWorkspaceDir={() => void actions.handleChooseWorkspaceDir()}
          onClearWorkspaceDir={() => {
            store.workspaceDir.set("");
            store.workspaceFiles.set([]);
          }}
          autoStartModel={store.autoStartModel}
          onToggleAutoStartModel={() => store.autoStartModel.update((v) => !v)}
          backgroundMode={store.backgroundMode}
          onToggleBackgroundMode={() => store.backgroundMode.update((v) => !v)}
          permissionMode={store.permissionMode}
          onSetPermissionMode={setPermissionMode}
          midStreamBehavior={store.midStreamBehavior}
          onSetMidStreamBehavior={(mode) => {
            store.midStreamBehavior.set(mode);
            showNotice(
              tr(
                store.locale(),
                mode === "queue" ? "notices.midStreamQueue" : "notices.midStreamSteer",
              ),
            );
          }}
          modelsSubTab={store.modelsSubTab}
          onSelectModelsSubTab={(sub) => store.modelsSubTab.set(sub)}
          cloudProviderKeys={store.cloudProviderKeys}
          onSaveProviderKey={(providerId, key) => {
            store.cloudProviderKeys.update((prev) => ({ ...prev, [providerId]: key }));
            void saveCloudApiKeySecure(key, providerId);
            const activeProv = detectCloudProvider(
              store.cloudConfig().baseUrl,
              store.cloudProviderUrls(),
            );
            if (store.routeTarget() === "cloud" && activeProv?.id === providerId) {
              store.cloudConfig.set({ ...store.cloudConfig(), apiKey: key });
              if (!key.trim() && !activeProv.isCustom) {
                store.routeTarget.set("local");
              }
            }
          }}
          cloudProviderUrls={store.cloudProviderUrls}
          onSaveProviderUrl={(providerId, url) => {
            store.cloudProviderUrls.update((prev) => ({ ...prev, [providerId]: url }));
            const activeProv = detectCloudProvider(
              store.cloudConfig().baseUrl,
              store.cloudProviderUrls(),
            );
            if (store.routeTarget() === "cloud" && activeProv?.id === providerId) {
              const fallback = CLOUD_PROVIDERS.find((p) => p.id === providerId)?.baseUrl ?? "";
              store.cloudConfig.set({
                ...store.cloudConfig(),
                baseUrl: url.trim() || fallback,
              });
            }
          }}
          cloudProviderModels={store.cloudProviderModels}
          onSetProviderModels={(providerId, models) => {
            store.cloudProviderModels.update((prev) => ({ ...prev, [providerId]: models }));
          }}
          onActivateCloudModel={(providerId, baseUrl, model) => {
            activateCloudModel(providerId as CloudProviderId, model, baseUrl);
          }}
          customSkills={store.customSkills}
          onAddCustomSkill={(sk) =>
            store.customSkills.update((list) => [
              ...list.filter((i) => i.command !== sk.command),
              sk,
            ])
          }
          onDeleteCustomSkill={(id) =>
            store.customSkills.update((list) => list.filter((i) => i.id !== id))
          }
          memories={store.memories}
          onAddMemory={(content) =>
            store.memories.update((list) => [
              { id: nextId("mem"), content, enabled: true, createdAt: Date.now() },
              ...list,
            ])
          }
          onToggleMemory={(id) =>
            store.memories.update((list) =>
              list.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
            )
          }
          onDeleteMemory={(id) =>
            store.memories.update((list) => list.filter((m) => m.id !== id))
          }
          engineBackend={store.engineBackend}
          onToggleBackend={() =>
            store.engineBackend.set(store.engineBackend() === "llama.cpp" ? "mlx" : "llama.cpp")
          }
          contextMode={store.contextMode}
          onCycleContextMode={() => {
            const order: ContextMode[] = ["16k", "32k-q8", "32k-q8q4", "64k-q4"];
            store.contextMode.set(order[(order.indexOf(store.contextMode()) + 1) % order.length]);
          }}
          specMode={store.specMode}
          onCycleSpecMode={() => {
            const order: SpecMode[] = ["ngram", "draft", "mtp"];
            store.specMode.set(order[(order.indexOf(store.specMode()) + 1) % order.length]);
          }}
          ecoMode={store.ecoMode}
          onToggleEcoMode={() => store.ecoMode.update((v) => !v)}
          idleUnloadMins={store.idleUnloadMins}
          onCycleIdleUnload={() => {
            const order = [0, 5, 10, 30];
            store.idleUnloadMins.set(
              order[(order.indexOf(store.idleUnloadMins()) + 1) % order.length],
            );
          }}
          cpuMoeOffload={store.cpuMoeOffload}
          onToggleCpuMoe={() => store.cpuMoeOffload.update((v) => !v)}
          autoRoute={store.autoRoute}
          onToggleAutoRoute={() => store.autoRoute.update((v) => !v)}
          localRag={store.localRag}
          onToggleLocalRag={() => store.localRag.update((v) => !v)}
          toolsEnabled={store.toolsEnabled}
          onToggleTools={() => store.toolsEnabled.update((v) => !v)}
          strictJson={store.strictJson}
          onToggleStrictJson={() => store.strictJson.update((v) => !v)}
          cachePrompt={store.cachePrompt}
          onToggleCachePrompt={() => store.cachePrompt.update((v) => !v)}
          onSaveKvSlot={() => {
            void saveKvSlot(store.baseUrl(), "stoa-slot.bin").then((ok) =>
              showNotice(ok ? "Saved KV slot to SSD" : "KV slot save failed"),
            );
          }}
          onRestoreKvSlot={() => {
            void restoreKvSlot(store.baseUrl(), "stoa-slot.bin").then((ok) =>
              showNotice(ok ? "Restored KV slot from SSD" : "KV slot restore failed"),
            );
          }}
          mcpUrl={store.mcpUrl}
          onMcpUrlChange={(v) => store.mcpUrl.set(v)}
          mcpConn={store.mcpConn}
          onConnectMcp={(url, token) => void actions.handleConnectMcp(url, token)}
          mcpRegistryEntries={store.mcpRegistryEntries}
          mcpRegistryConns={store.mcpRegistryConns}
          onAddMcpRegistryEntry={(entry) => void actions.handleAddMcpRegistryEntry(entry)}
          onToggleMcpRegistryEntry={(id) => void actions.handleToggleMcpRegistryEntry(id)}
          onRemoveMcpRegistryEntry={(id) => void actions.handleRemoveMcpRegistryEntry(id)}
          onAddHfModel={(spec) => actions.handleAddHfModel(spec)}
          chromeMcpConn={store.chromeMcpConn}
          onToggleChromeMcp={() => void actions.handleToggleChromeMcp()}
          gmailSession={store.gmailSession}
          onToggleGmail={() => {
            if (store.gmailSession()) {
              void disconnectGoogleGmail().then(() => {
                store.gmailSession.set(null);
                showNotice(store.locale() === "zh" ? "已断开 Google Gmail" : "Disconnected Google Gmail");
              });
              return;
            }
            showNotice(
              store.locale() === "zh"
                ? "正在打开浏览器授权 Google Gmail…"
                : "Opening browser for Google Gmail sign-in…",
            );
            void connectGoogleGmailOneClick()
              .then((sess) => {
                store.gmailSession.set(sess);
                showNotice(
                  store.locale() === "zh"
                    ? `已连接 Google Gmail（${sess.email}）`
                    : `Connected Google Gmail (${sess.email})`,
                );
              })
              .catch((err) => {
                const msg = err instanceof Error ? err.message : String(err);
                showNotice(`Google Gmail: ${msg}`);
              });
          }}
          remoteDevices={store.remoteDevices}
          remoteDesktop={store.remoteDesktop}
          remoteConnected={store.remoteConnected}
          customRelayUrl={store.customRelayUrl}
          onSaveCustomRelayUrl={(url) => void actions.handleSaveCustomRelayUrl(url)}
          onPairDesktop={(raw) => {
            const parsed = parsePairingLink(raw);
            if (!parsed) {
              showNotice(
                store.locale() === "zh"
                  ? "无效的配对链接（应以 stoa://pair?url=...&token=... 开头）"
                  : "Invalid pairing link (expected stoa://pair?url=...&token=...)",
              );
              return;
            }
            const prev = store.remoteDevices();
            const existing = prev.find((d) => d.name === parsed.name || d.url === parsed.url);
            const nextDev = existing ? { ...parsed, id: existing.id } : parsed;
            const nextList = existing
              ? prev.map((d) => (d.id === existing.id ? nextDev : d))
              : [...prev, nextDev];
            store.remoteDevices.set(nextList);
            store.activeRemoteDeviceId.set(nextDev.id);
            void saveRemoteDevices(nextList, nextDev.id);
            showNotice(
              store.locale() === "zh"
                ? `已配对桌面端：${nextDev.name}`
                : `Paired with Desktop: ${nextDev.name}`,
            );
          }}
          onSelectRemoteDevice={selectRemoteDevice}
          onUnpairDesktop={(id) => {
            const prev = store.remoteDevices();
            const targetId = id ?? store.remoteDesktop()?.id ?? null;
            const nextList = targetId ? prev.filter((d) => d.id !== targetId) : [];
            const nextActive =
              store.activeRemoteDeviceId() === targetId
                ? (nextList[0]?.id ?? null)
                : store.activeRemoteDeviceId();
            store.remoteDevices.set(nextList);
            store.activeRemoteDeviceId.set(nextActive);
            if (nextList.length === 0) store.remoteConnected.set(false);
            void saveRemoteDevices(nextList, nextActive);
            showNotice(store.locale() === "zh" ? "已移除该桌面端配对" : "Removed paired desktop");
          }}
          searchApiProvider={store.searchApiProvider}
          searchApiKey={store.searchApiKey}
          onSetSearchApiProvider={(prov) => store.searchApiProvider.set(prov)}
          onSaveSearchApiKey={(key) => {
            store.searchApiKey.set(key);
            void saveSearchApiKeySecure(key);
            if (!key) {
              showNotice(tr(store.locale(), "notices.searchApiCleared"));
            } else {
              const provLabel = store.searchApiProvider() === "brave" ? "Brave" : "Tavily";
              showNotice(tr(store.locale(), "notices.searchApiSaved", { provider: provLabel }));
            }
          }}
          gatewayRunning={store.gatewayRunning}
          onToggleGateway={() => void actions.handleToggleGateway()}
          baseUrl={store.baseUrl}
          onBaseUrlChange={(v) => store.baseUrl.set(v)}
          cloudConfig={store.cloudConfig}
          onCloudConfigChange={(patch) => {
            const next = { ...store.cloudConfig(), ...patch };
            store.cloudConfig.set(next);
            if (patch.apiKey !== undefined) void saveCloudApiKeySecure(patch.apiKey);
          }}
          providerFailoverOrder={store.providerFailoverOrder}
          onSetProviderFailoverOrder={(order) => store.providerFailoverOrder.set(order)}
          settingsSearchQuery={store.settingsSearchQuery}
          onSetSettingsSearchQuery={(q) => store.settingsSearchQuery.set(q)}
          onCheckUpdates={() => {
            void promptForUpdate().then(() => showNotice(tr(store.locale(), "notices.checkedUpdates")));
          }}
          onClose={() => store.drawerOpen.set(false)}
          onNotice={showNotice}
        />
      </If>

      <If when={desktop}>
        <QuickAskPanel
          t={store.t}
          locale={store.locale}
          open={store.quickAskOpen}
          onClose={() => store.quickAskOpen.set(false)}
          route={store.routeTarget}
          baseUrl={store.baseUrl}
          cloud={store.cloudConfig}
          modelName={store.currentModelDisplay}
        />
      </If>

      <If when={store.isFileDragOver()}>
        <View
          class="absolute inset-0 items-center justify-center p-8"
          style={{ backgroundColor: "rgba(10, 108, 255, 0.10)" }}
        >
          <View class="px-6 py-4 rounded-[20px] bg-card border-2 border-accent shadow-lg items-center gap-2">
            <Icon name="paperclip" size={22} tone="accent" />
            <Text class="text-[14px] font-medium text-foreground">{store.t().dropFilesHint}</Text>
          </View>
        </View>
      </If>

      <If when={store.searchOpen()}>
        <CommandPalette
          t={store.t}
          locale={store.locale}
          sessions={store.sessions}
          activeSessionId={store.activeSessionId}
          onSelectSession={(id) => store.activeSessionId.set(id)}
          onNewThread={() => {
            openOrCreateEmptyThread(store);
            focusComposer();
          }}
          onOpenModels={() => openDrawer("models")}
          onToggleWeb={() => {
            store.webSearchEnabled.update((v) => !v);
            showNotice(store.webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
          }}
          onOpenSettings={() => openDrawer("general")}
          onClose={() => store.searchOpen.set(false)}
        />
      </If>

      <If when={Boolean(store.pendingApproval())}>
        <ApprovalModal t={store.t} locale={store.locale} pending={store.pendingApproval} />
      </If>

      <If when={Boolean(store.pendingAskUser())}>
        <AskUserModal locale={store.locale} pending={store.pendingAskUser} />
      </If>

      <If when={Boolean(store.pendingWebSetup())}>
        <WebSetupModal locale={store.locale} pending={store.pendingWebSetup} />
      </If>

      <CompareModal
        open={() => store.compareModalPrompt() !== null}
        locale={store.locale}
        initialPrompt={() => store.compareModalPrompt() ?? ""}
        systemPrompt={() => store.customSystemPrompt().trim() || store.systemPrompt()}
        options={() => {
          const list: CompareModelOption[] = [
            {
              id: "local-active",
              label: `Local · ${store.currentModelDisplay()}`,
              route: "local",
              baseUrl: store.baseUrl(),
            },
          ];
          const keys = store.cloudProviderKeys();
          const urls = store.cloudProviderUrls();
          const models = store.cloudProviderModels();
          for (const prov of CLOUD_PROVIDERS) {
            const key = (keys[prov.id] ?? "").trim();
            const url = (urls[prov.id] ?? prov.baseUrl).trim();
            if (!key && !prov.isCustom) continue;
            if (!url) continue;
            const provModels = models[prov.id]?.length ? models[prov.id] : prov.models;
            for (const m of provModels.slice(0, 2)) {
              list.push({
                id: `${prov.id}:${m}`,
                label: `${prov.label} · ${m}`,
                route: "cloud",
                baseUrl: url,
                apiKey: key || undefined,
                modelId: m,
              });
            }
          }
          return list;
        }}
        onAdopt={(prompt, content, modelLabel) => {
          const active = store.activeSession();
          const userMsg: ChatMessage = { id: nextId("msg"), role: "user", content: prompt };
          const assistantMsg: ChatMessage = {
            id: nextId("msg"),
            role: "assistant",
            content,
            modelName: modelLabel,
          };
          updateSession(active.id, (s) => ({
            ...s,
            updatedAt: Date.now(),
            messages: [...s.messages, userMsg, assistantMsg],
          }));
          showNotice(tr(store.locale(), "compare.adoptedNotice", { model: modelLabel }));
        }}
        onClose={() => store.compareModalPrompt.set(null)}
      />

      <RemoteScreenModal
        open={remoteScreenOpen}
        locale={store.locale}
        remoteConfig={store.remoteDesktop}
        onClose={() => remoteScreenOpen.set(false)}
        onNotice={showNotice}
      />

      {/* Mobile Multi-Desktop Switcher Sheet */}
      <If when={!desktop && deviceSwitcherOpen()}>
        <View
          role="button"
          class="absolute inset-0 z-50 bg-black/45 justify-end"
          onPress={() => deviceSwitcherOpen.set(false)}
        >
          <View
            class="w-full rounded-t-2xl bg-card border-t border-border px-4 pt-3.5 pb-6 flex-col gap-3"
            style={{ paddingBottom: Math.max(safeArea().bottom, 20) }}
            onPress={() => {}}
          >
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-semibold text-foreground">
                {store.locale() === "zh" ? "切换桌面端设备" : "Switch Desktop Device"}
              </Text>
              <View
                role="button"
                class="px-2.5 py-1 rounded-lg bg-secondary active:scale-95"
                onPress={() => {
                  deviceSwitcherOpen.set(false);
                  openDrawer("privacy");
                }}
              >
                <Text class="text-xs font-medium text-foreground">
                  {store.locale() === "zh" ? "+ 添加电脑" : "+ Add Desktop"}
                </Text>
              </View>
            </View>
            <View class="flex-col gap-1.5">
              <Each of={store.remoteDevices()} key={(d) => d.id}>
                {(dev) => {
                  const isActive = () => store.remoteDesktop()?.id === dev().id;
                  const online = () =>
                    isActive() ? store.remoteConnected() : Boolean(deviceOnlineMap()[dev().id]);
                  const info = () => formatDisplayRemoteHost(dev().url);
                  return (
                    <View
                      role="button"
                      class={`px-3.5 py-2.5 rounded-xl border flex-row items-center justify-between gap-2 active:scale-[0.99] ${
                        isActive()
                          ? "bg-secondary border-foreground/20"
                          : "bg-background border-border/70"
                      }`}
                      onPress={() => selectRemoteDevice(dev().id)}
                    >
                      <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                        <View
                          class={`w-2 h-2 rounded-full ${
                            online() ? "bg-emerald-500" : "bg-muted-foreground/40"
                          }`}
                        />
                        <View class="flex-col min-w-0 flex-1">
                          <Text class="text-[13px] font-medium text-foreground">
                            {dev().name}
                          </Text>
                          <Text class="text-[11px] text-muted-foreground">
                            {online()
                              ? store.locale() === "zh"
                                ? "在线"
                                : "Online"
                              : store.locale() === "zh"
                                ? "离线"
                                : "Offline"}{" "}
                            · {info().isRelay ? "5G Relay" : "LAN"} ({info().host})
                          </Text>
                        </View>
                      </View>
                      <If when={isActive()}>
                        <Text class="text-xs font-medium text-emerald-600">✓</Text>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </View>
      </If>

      {/* Sonner / DeepSeek-Harness style floating Toast above Composer (click to dismiss) */}
      <If when={Boolean(store.notice())}>
        <View
          role="button"
          class="absolute bottom-20 right-6 active:scale-95 transition-all"
          style={{ zIndex: 120 }}
          onPress={() => store.notice.set("")}
        >
          <View class="px-3.5 py-2 rounded-full bg-foreground shadow-lg flex-row items-center gap-2">
            <View class="w-1.5 h-1.5 rounded-full bg-accent" />
            <Text class="text-xs font-medium text-background">{store.notice()}</Text>
          </View>
        </View>
      </If>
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
