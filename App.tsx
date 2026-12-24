import { cleanup, computed, effect, mount, signal, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import { executeAssistantTurn } from "./src/agent-runner";
import { checkServerHealth, restoreKvSlot, saveKvSlot } from "./src/client";
import { CLOUD_PROVIDERS, detectCloudProvider, type CloudProviderId } from "./src/cloud-presets";
import { matchSlashCommands, resolveExactSlashCommand, type SlashCommand } from "./src/commands";
import { ApprovalModal } from "./src/components/ApprovalModal";
import { AskUserModal } from "./src/components/AskUserModal";
import { CommandPalette } from "./src/components/CommandPalette";
import { Composer } from "./src/components/Composer";
import { EngineDrawer, type SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList } from "./src/components/MessageList";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { Sidebar } from "./src/components/Sidebar";
import { TopBar } from "./src/components/TopBar";
import { WebSetupModal, type WebSetupDecision } from "./src/components/WebSetupModal";
import { WelcomeStage } from "./src/components/WelcomeStage";
import { WorkspacePanel } from "./src/components/WorkspacePanel";
import { createEngineActions } from "./src/controllers/engine-actions";
import { handleGlobalKeyDown, registerGlobalKeymap } from "./src/controllers/shortcuts";
import { dispatchSlashCommand } from "./src/controllers/slash-actions";
import { registerDesktopBridge } from "./src/desktop-bridge";
import { cancelActiveDownload, getEngineRssMb, type SpecMode } from "./src/engine";
import { detectHardwareProfile, type ContextMode } from "./src/fit";
import type { ApprovalOutcome, ApprovalRequest } from "./src/harness";
import { tr } from "./src/i18n";
import {
  isImageFilePath,
  loadImageFromPath,
  pasteClipboardImage,
  pickLocalImages,
} from "./src/images";
import {
  loadAllProviderApiKeys,
  loadCloudApiKeySecure,
  saveCloudApiKeySecure,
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
import { loadPersistedState, savePersistedState } from "./src/storage";
import {
  createAppStore,
  hydrateAppStore,
  makeSession,
  nextId,
  openOrCreateEmptyThread,
  snapshotAppStore,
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
  let activeAbort: AbortController | null = null;
  let lastActivityAt = Date.now();
  let idleUnloadedModelId: string | null = null;
  const sessionApprovedTools = new Set<string>();

  function showNotice(msg: string) {
    store.notice.set(msg);
    setTimeout(() => {
      if (store.notice() === msg) store.notice.set("");
    }, 3500);
  }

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

  function requestToolApproval(req: ApprovalRequest): Promise<ApprovalOutcome> {
    if (req.scopeKey && req.riskLevel !== "high" && sessionApprovedTools.has(req.scopeKey)) {
      return Promise.resolve({ decision: "allow-session" });
    }
    return new Promise<ApprovalOutcome>((resolve) => {
      store.pendingApproval.set({
        req,
        resolve: (outcome) => {
          store.pendingApproval.set(null);
          if (outcome.decision === "allow-session" && req.scopeKey && req.riskLevel !== "high") {
            sessionApprovedTools.add(req.scopeKey);
          }
          resolve(outcome);
        },
      });
    });
  }

  function requestAskUser(question: string, options: string[]): Promise<string> {
    return new Promise<string>((resolve) => {
      store.pendingAskUser.set({
        question,
        options,
        resolve: (answer) => {
          store.pendingAskUser.set(null);
          resolve(answer);
        },
      });
    });
  }

  function requestWebSetup(query: string): Promise<WebSetupDecision> {
    return new Promise<WebSetupDecision>((resolve) => {
      store.pendingWebSetup.set({
        query,
        resolve: (decision) => {
          store.pendingWebSetup.set(null);
          resolve(decision);
        },
      });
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
  });

  function executeSlashCommand(cmd: SlashCommand, trailingText = "") {
    dispatchSlashCommand(cmd, trailingText, {
      store,
      updateSession,
      sendPrompt: (text) => void sendPrompt(text),
      openDrawer,
      exportSession: () => void actions.handleExportSession(),
      stopEngine: actions.handleStopEngine,
      showNotice,
    });
  }

  async function runAssistantTurn(
    sessionId: string,
    userText: string,
    images: ImageAttachment[],
    previousVersions?: MessageVersion[],
  ) {
    lastActivityAt = Date.now();
    const session = store.sessions().find((s) => s.id === sessionId);
    if (!session) return;

    store.isGenerating.set(true);
    activeAbort = new AbortController();

    try {
      await executeAssistantTurn({
        sessionId,
        session,
        userText,
        images,
        abortSignal: activeAbort.signal,
        nextId,
        previousVersions,
        locale: store.locale(),
        routeTarget: store.routeTarget(),
        baseUrl: store.baseUrl(),
        cloudConfig: store.cloudConfig(),
        localRag: store.localRag(),
        attachedDocs: store.attachedDocs(),
        webSearchEnabled: store.webSearchEnabled(),
        autoRoute: store.autoRoute(),
        enableThinking: store.enableThinking(),
        maxTokens: store.maxTokens(),
        temperature: store.temperature(),
        cachePrompt: store.cachePrompt(),
        strictJson: store.strictJson(),
        toolsEnabled: store.toolsEnabled(),
        permissionMode: store.permissionMode(),
        workspaceDir: store.workspaceDir(),
        workspaceFiles: store.workspaceFiles(),
        memories: store.memories(),
        systemPrompt: store.systemPrompt(),
        customSystemPrompt: store.customSystemPrompt(),
        mcpConn: store.mcpConn(),
        chromeMcpConn: store.chromeMcpConn(),
        setEnableThinking: (v) => store.enableThinking.set(v),
        setMaxTokens: (v) => store.maxTokens.set(v),
        setStreamingOverlay: (v) => store.streamingOverlay.set(v),
        updateSession,
        requestToolApproval,
        requestAskUser,
        requestWebSetup,
        connectChromeMcp: async () => {
          await actions.handleToggleChromeMcp();
          return Boolean(store.chromeMcpConn());
        },
        openIntegrationsSettings: () => openDrawer("integrations"),
        disableWebSearch: () => store.webSearchEnabled.set(false),
        showNotice,
      });
    } finally {
      store.isGenerating.set(false);
      activeAbort = null;
      lastActivityAt = Date.now();
      const latest = store.sessions().find((s) => s.id === sessionId)?.messages.slice(-1)[0];
      if (latest && latest.role === "assistant" && latest.content) {
        actions.notifyIfBackground("Stoa · Reply Ready", latest.content);
      }
      const q = store.queuedPrompts();
      if (q.length > 0) {
        const [nextPrompt, ...rest] = q;
        store.queuedPrompts.set(rest);
        setTimeout(() => void sendPrompt(nextPrompt), 60);
      }
    }
  }

  async function sendPrompt(overrideText?: string) {
    const text = (overrideText ?? store.draft()).trim();
    if (!text) return;

    if (store.isGenerating()) {
      if (!overrideText) store.draft.set("");
      if (store.midStreamBehavior() === "steer") {
        store.queuedPrompts.update((q) => [text, ...q]);
        activeAbort?.abort();
        showNotice(tr(store.locale(), "notices.steeringNow"));
      } else {
        store.queuedPrompts.update((q) => [...q, text]);
        showNotice(`${store.t().queuedLabel} (${store.queuedPrompts().length})`);
      }
      return;
    }

    const slash = resolveExactSlashCommand(text, store.customSkills());
    if (slash) {
      executeSlashCommand(slash, text.slice(slash.command.length).trim());
      return;
    }

    // Auto-wake or auto-start a cached local model if local server is offline
    if (desktop && store.routeTarget() === "local") {
      const currentHealth = await checkServerHealth(store.baseUrl());
      store.status.set(currentHealth);
      if (currentHealth.state !== "online") {
        let targetSpec: ModelSpec | undefined;
        let shouldRestoreKv = false;
        const catalog = store.allModels();
        if (idleUnloadedModelId) {
          targetSpec = catalog.find((m) => m.id === idleUnloadedModelId);
          idleUnloadedModelId = null;
          shouldRestoreKv = true;
        } else {
          const cached = store.cachedModels();
          targetSpec = catalog.find((m) => Boolean(cached[m.id]));
          if (!targetSpec) {
            await actions.refreshModelsAndGgufs();
            const rescanned = store.cachedModels();
            targetSpec = catalog.find((m) => Boolean(rescanned[m.id]));
          }
        }

        if (targetSpec) {
          showNotice(tr(store.locale(), "notices.autoStarting", { model: targetSpec.name }));
          await actions.handleStartModel(targetSpec);
          if (shouldRestoreKv) {
            await restoreKvSlot(store.baseUrl(), `stoa-${targetSpec.id}.bin`).catch(() => undefined);
          }
        } else {
          openDrawer("models");
          showNotice(tr(store.locale(), "notices.noCachedLocal"));
          return;
        }
      }
    }

    const imgs = store.pendingImages();
    if (!overrideText) store.draft.set("");
    store.pendingImages.set([]);

    const cur = store.activeSession();
    const userMsg: ChatMessage = {
      id: nextId("msg"),
      role: "user",
      content: text,
      images: imgs.length > 0 ? imgs : undefined,
    };
    const nextTitle =
      cur.messages.length === 0 ? text.slice(0, 32) + (text.length > 32 ? "…" : "") : cur.title;

    updateSession(cur.id, (s) => ({
      ...s,
      title: nextTitle,
      updatedAt: Date.now(),
      messages: [...s.messages, userMsg],
    }));
    await runAssistantTurn(cur.id, text, imgs);
  }

  async function handleRegenerate(assistantMsgId: string) {
    const cur = store.activeSession();
    const idx = cur.messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    const prevUser = cur.messages[idx - 1];
    const oldAssistant = cur.messages[idx];
    if (prevUser.role !== "user") return;
    const priorVersions: MessageVersion[] =
      oldAssistant.versions && oldAssistant.versions.length > 0
        ? oldAssistant.versions
        : oldAssistant.content
          ? [
              {
                content: oldAssistant.content,
                reasoning: oldAssistant.reasoning,
                toolCalls: oldAssistant.toolCalls,
                sources: oldAssistant.sources,
                metrics: oldAssistant.metrics,
                plan: oldAssistant.plan,
              },
            ]
          : [];
    updateSession(cur.id, (s) => ({ ...s, messages: s.messages.slice(0, idx) }));
    await runAssistantTurn(cur.id, prevUser.content, prevUser.images ?? [], priorVersions);
  }

  function handleSwitchVersion(msgId: string, versionIndex: number) {
    const cur = store.activeSession();
    updateSession(cur.id, (s) => ({
      ...s,
      messages: s.messages.map((m) => {
        if (m.id !== msgId || !m.versions || !m.versions[versionIndex]) return m;
        const v = m.versions[versionIndex];
        return {
          ...m,
          content: v.content,
          reasoning: v.reasoning,
          toolCalls: v.toolCalls,
          sources: v.sources,
          metrics: v.metrics,
          plan: v.plan,
          activeVersionIndex: versionIndex,
        };
      }),
    }));
  }

  // Hydrate persisted state + hardware + Keychain + Auto-Start on launch
  effect(() => {
    void (async () => {
      const [persisted, hw, secureKey, providerKeys] = await Promise.all([
        loadPersistedState(),
        detectHardwareProfile(),
        loadCloudApiKeySecure(),
        loadAllProviderApiKeys(CLOUD_PROVIDERS.map((p) => p.id)),
      ]);
      store.hardware.set(hw);
      store.cloudProviderKeys.set(providerKeys);
      hydrateAppStore(store, persisted, secureKey, (dir) => {
        void actions.refreshWorkspaceFiles(dir);
      });
      // Guard against stale persisted cloud route when no API key is configured
      if (store.routeTarget() === "cloud") {
        const activeProv = detectCloudProvider(
          store.cloudConfig().baseUrl,
          store.cloudProviderUrls(),
        );
        const provKey = activeProv ? (providerKeys[activeProv.id] ?? "").trim() : "";
        const mergedKey = store.cloudConfig().apiKey.trim() || provKey;
        if (mergedKey) {
          store.cloudConfig.set({ ...store.cloudConfig(), apiKey: mergedKey });
        } else if (!activeProv?.isCustom || !store.cloudProviderUrls().custom?.trim()) {
          store.routeTarget.set("local");
        }
      }
      store.hydrated.set(true);
      await Promise.all([actions.refreshHealth(), actions.refreshModelsAndGgufs()]);

      if (
        desktop &&
        store.autoStartModel() &&
        store.routeTarget() === "local" &&
        store.status().state !== "online"
      ) {
        const cached = store.cachedModels();
        const catalog = store.allModels();
        const preferred =
          (store.lastModelId()
            ? catalog.find((m) => m.id === store.lastModelId() && Boolean(cached[m.id]))
            : undefined) ?? catalog.find((m) => Boolean(cached[m.id]));
        if (preferred) {
          showNotice(tr(store.locale(), "notices.autoWarming", { model: preferred.name }));
          void actions.handleStartModel(preferred).then(() => {
            void restoreKvSlot(store.baseUrl(), `stoa-${preferred.id}.bin`).catch(() => undefined);
          });
        }
      }
    })();
  });

  // Debounced persistence (pauses during active streaming)
  effect(() => {
    if (!store.hydrated() || store.isGenerating()) return;
    const payload = snapshotAppStore(store);
    const timer = setTimeout(() => {
      void savePersistedState(payload);
    }, 350);
    cleanup(() => clearTimeout(timer));
  });

  // Animated progress dots while generating
  effect(() => {
    if (!store.isGenerating()) {
      store.progressStep.set(0);
      return;
    }
    const id = setInterval(() => store.progressStep.update((n) => (n + 1) % 3), 360);
    cleanup(() => clearInterval(id));
  });

  // Scheduled Tasks ticker (checks every 60s when idle)
  effect(() => {
    if (!desktop) return;
    const id = setInterval(() => {
      if (store.isGenerating()) return;
      const now = Date.now();
      const due = store
        .scheduledTasks()
        .find((tk) => tk.enabled && now - (tk.lastRunAt ?? 0) >= tk.intervalMins * 60_000);
      if (!due) return;
      store.scheduledTasks.update((list) =>
        list.map((tk) => (tk.id === due.id ? { ...tk, lastRunAt: now } : tk)),
      );
      const s = makeSession(`[Auto] ${due.title}`);
      store.sessions.set([s, ...store.sessions()]);
      store.activeSessionId.set(s.id);
      void sendPrompt(due.prompt);
    }, 60_000);
    cleanup(() => clearInterval(id));
  });

  // Live RSS memory monitor while local engine is running
  effect(() => {
    if (!desktop || !store.runningModelId()) {
      store.engineRssMb.set(null);
      return;
    }
    const poll = () => {
      void getEngineRssMb().then((mb) => {
        if (store.runningModelId()) store.engineRssMb.set(mb);
      });
    };
    poll();
    const id = setInterval(poll, 5000);
    cleanup(() => clearInterval(id));
  });

  // Background sleep & Idle Auto-Unload
  effect(() => {
    if (!desktop || mainWindowOpen() || !store.backgroundMode()) return;
    const timer = setTimeout(() => {
      if (!mainWindowOpen() && store.runningModelId() && !store.isGenerating()) {
        const unloadedId = store.runningModelId();
        void saveKvSlot(store.baseUrl(), `stoa-${unloadedId}.bin`)
          .catch(() => undefined)
          .finally(() => {
            idleUnloadedModelId = unloadedId;
            actions.handleStopEngine();
          });
      }
    }, 120_000);
    cleanup(() => clearTimeout(timer));
  });

  effect(() => {
    const mins = store.idleUnloadMins();
    if (!desktop || mins <= 0) return;
    const id = setInterval(() => {
      if (
        store.runningModelId() &&
        !store.isGenerating() &&
        Date.now() - lastActivityAt >= mins * 60_000
      ) {
        void (async () => {
          const unloadedId = store.runningModelId();
          await saveKvSlot(store.baseUrl(), `stoa-${unloadedId}.bin`).catch(() => undefined);
          idleUnloadedModelId = unloadedId;
          actions.handleStopEngine();
          showNotice(`Idle ${mins}m: saved KV to SSD & freed RAM (auto-wakes on next prompt)`);
        })();
      }
    }, 30_000);
    cleanup(() => clearInterval(id));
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
        void promptForUpdate().then(() => showNotice("Checked for Stoa updates"));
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
      showNotice,
      abortGeneration: () => activeAbort?.abort(),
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
      onAskQuery: (query) => void sendPrompt(query),
      onImportGguf: actions.handleImportLocalGgufPath,
      onMountFiles: (mounted) => {
        store.attachedDocs.update((list) => [...list, ...mounted]);
        showNotice(`Mounted ${mounted.length} file(s) from Finder for Local RAG`);
      },
    });
    cleanup(dispose);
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
    if (!key && !prov.isCustom) {
      store.modelsSubTab.set("cloud");
      openDrawer("models");
      showNotice(
        store.locale() === "zh"
          ? `请先为 ${prov.label} 配置 API Key`
          : `Please enter an API Key for ${prov.label} first`,
      );
      return;
    }
    store.cloudConfig.set({
      baseUrl: resolvedBaseUrl,
      apiKey: key,
      model,
    });
    store.routeTarget.set("cloud");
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
        if (store.queuedPrompts().length > 0) activeAbort?.abort();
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
        const order = [1024, 2048, 4096, 8192];
        const cur = store.maxTokens();
        const next = order.find((v) => v > cur) ?? order[0];
        store.maxTokens.set(next);
      }}
      isGenerating={store.isGenerating}
      canSend={store.canSend}
      showDisclaimer={() => !store.isEmptyThread()}
      focusNonce={composerFocusNonce}
      onSend={() => void sendPrompt()}
      onStop={() => activeAbort?.abort()}
    />
  );

  return (
    <View
      class="flex-1 flex-row bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] relative"
      onKeyDown={(e) =>
        handleGlobalKeyDown(e, {
          store,
          openDrawer,
          chooseWorkspaceDir: () => void actions.handleChooseWorkspaceDir(),
          focusComposer,
          showNotice,
          abortGeneration: () => activeAbort?.abort(),
        })
      }
      onFileDragEnter={() => store.isFileDragOver.set(true)}
      onFileDragLeave={() => store.isFileDragOver.set(false)}
      onFileDrop={(e) => {
        store.isFileDragOver.set(false);
        void (async () => {
          const mounted: AttachedDocument[] = [];
          const droppedImages: ImageAttachment[] = [];
          for (const uri of e.uris ?? []) {
            const clean = uri.startsWith("file://")
              ? decodeURIComponent(uri.replace(/^file:\/\//, ""))
              : uri;
            if (clean.toLowerCase().endsWith(".gguf")) {
              await actions.handleImportLocalGgufPath(clean);
              continue;
            }
            if (isImageFilePath(clean)) {
              const img = await loadImageFromPath(clean);
              if (img) droppedImages.push(img);
              continue;
            }
            const doc = await mountFileFromPath(clean);
            if (doc) mounted.push(doc);
          }
          if (droppedImages.length > 0) {
            store.pendingImages.update((list) => [...list, ...droppedImages]);
            showNotice(tr(store.locale(), "notices.droppedImages", { count: droppedImages.length }));
          }
          if (mounted.length > 0) {
            store.attachedDocs.update((list) => [...list, ...mounted]);
            showNotice(tr(store.locale(), "notices.droppedFiles", { count: mounted.length }));
          }
        })();
      }}
    >
      <If when={store.sidebarOpen()}>
        <Sidebar
          t={store.t}
          locale={store.locale}
          sessions={store.sessions}
          activeSessionId={store.activeSessionId}
          onOpenSearch={() => store.searchOpen.set(true)}
          onNewThread={() => {
            openOrCreateEmptyThread(store);
            focusComposer();
          }}
          onSelectSession={(id) => {
            store.activeSessionId.set(id);
            store.mainView.set("chat");
          }}
          onDeleteSession={(id) => {
            const next = store.sessions().filter((s) => s.id !== id);
            if (next.length === 0) return;
            store.sessions.set(next);
            if (store.activeSessionId() === id) store.activeSessionId.set(next[0].id);
          }}
          onBatchDeleteSessions={(ids) => {
            const removeSet = new Set(ids);
            const remaining = store.sessions().filter((s) => !removeSet.has(s.id));
            if (remaining.length === 0) {
              const fresh = makeSession(store.t().newThread);
              store.sessions.set([fresh]);
              store.activeSessionId.set(fresh.id);
              return;
            }
            store.sessions.set(remaining);
            if (removeSet.has(store.activeSessionId())) {
              store.activeSessionId.set(remaining[0].id);
            }
          }}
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
      </If>

      {/* Main Column */}
      <View class="flex-1 flex-col min-w-0 bg-background relative">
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
          workspacePanelOpen={store.workspacePanelOpen}
          settingsActive={() => store.drawerOpen() && store.drawerTab() !== "models"}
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
                    onCopied={showNotice}
                  />
                  <View class="px-6 pb-5 pt-2">{renderComposer("up")}</View>
                </View>
              }
            >
              <WelcomeStage
                t={store.t}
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

        <If when={Boolean(store.notice())}>
          <View class="absolute top-12 self-center px-4 py-1.5 rounded-full bg-card border border-border/70 shadow-lg">
            <Text class="text-[12px] font-medium text-foreground">{store.notice()}</Text>
          </View>
        </If>
      </View>

      {/* Right Workspace & Artifacts Dock */}
      <If when={desktop && store.workspacePanelOpen()}>
        <WorkspacePanel
          locale={store.locale}
          rootDir={store.workspaceDir}
          activeTab={store.rightDockTab}
          onSelectTab={(tab) => store.rightDockTab.set(tab)}
          artifact={store.activeArtifact}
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
            showNotice("Download cancelled");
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
          onConnectMcp={() => void actions.handleConnectMcp()}
          chromeMcpConn={store.chromeMcpConn}
          onToggleChromeMcp={() => void actions.handleToggleChromeMcp()}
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
          onCheckUpdates={() => {
            void promptForUpdate().then(() => showNotice("Checked for Stoa updates"));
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
      title="Stoa — Local LLM Workbench"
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
