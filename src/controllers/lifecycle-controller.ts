import { batch, cleanup, effect, untracked, UrlScheme } from "nsh";
import { cliDetectionDone, readyCliProviderIds } from "../cli-backend";
import { restoreKvSlot, saveKvSlot } from "../client";
import { CLOUD_PROVIDERS, detectCloudProvider, isCloudConfigReady } from "../cloud-presets";
import { getEngineRssMb } from "../engine";
import { detectHardwareProfile } from "../fit";
import {
  pushGatewayRouterConfig,
  pushRemoteDesktopState,
  type RemoteAvailableModel,
  type RemoteDesktopSnapshot,
  type RemoteProviderHealth,
} from "../gateway";
import { loadGoogleGmailSession } from "../gmail";
import { tr } from "../i18n";
import { SessionKvSlotManager } from "../kv-cache";
import { pushAppNotification } from "../notifications";
import {
  buildCompliantFailoverCandidates,
  getDailyUsageSummary,
  getProviderHealth,
  providerHealthVersion,
} from "../provider-pool";
import {
  connectRemoteDesktopWs,
  fetchRemoteDesktopStatus,
  formatDisplayRemoteHost,
  isRelayRoomUrl,
  loadSavedCustomRelayUrl,
  loadSavedRemoteDevices,
  RemoteHttpError,
  sendRemoteApproval,
} from "../remote-client";
import {
  loadAllProviderApiKeys,
  loadCloudApiKeySecure,
  loadSearchApiKeySecure,
} from "../keychain";
import { connectChromeMcp, isChromeMcpConnected } from "../mcp-stdio";
import type { ModelSpec } from "../models";
import { loadUserDiskSkills } from "../skills-loader";
import {
  hydrateSessionMessages,
  loadPersistedState,
  onStorageProblem,
  savePersistedState,
} from "../storage";
import {
  hydrateAppStore,
  makeSession,
  mirrorRemoteSessions,
  snapshotAppStore,
  type AppStore,
} from "../store/useAppStore";
import { cleanupOldSpillFiles } from "../tools/sandbox";
import { parseStoaUrl } from "../url-handler";
import { cleanupOldVoiceFiles } from "../voice";
import { setCloudVoiceEnabled } from "../voice-tts";

export interface AppLifecycleHooks {
  desktop: boolean;
  store: AppStore;
  mainWindowOpen: () => boolean;
  getLastActivityAt: () => number;
  setIdleUnloadedModelId: (id: string | null) => void;
  showNotice: (msg: string) => void;
  refreshWorkspaceFiles: (dir: string) => Promise<void>;
  refreshHealth: () => Promise<void>;
  refreshModelsAndGgufs: () => Promise<void>;
  loadMcpRegistry: () => Promise<void>;
  startModel: (spec: ModelSpec) => Promise<void>;
  autoStartGateway?: () => Promise<void>;
  stopEngine: () => void;
  sendPrompt: (text: string) => void;
  onPairDeepLink?: (rawUrl: string) => void;
}

const SAVE_DEBOUNCE_MS = 350;
const CHECKPOINT_INTERVAL_MS = 3000;
const SAVE_FAILURE_NOTICE_MS = 60_000;

/**
 * Registers all background/lifecycle effects extracted from App.tsx:
 * launch hydration, debounced persistence, lazy thread loading, scheduled
 * tasks ticker, live RSS monitor, and background/idle KV-saving auto-unload.
 */
export function registerAppLifecycle(hooks: AppLifecycleHooks): void {
  const { desktop, store, showNotice } = hooks;
  let lastSaveAt = 0;
  let lastSaveFailureNoticeAt = 0;

  // 1. Hydrate persisted state + hardware + Keychain + MCP Registry + Auto-Start
  effect(() => {
    let disposed = false;
    cleanup(() => {
      disposed = true;
    });
    void (async () => {
      const [persisted, hw, secureKey, providerKeys, searchKey, gmailSess, savedRemotes, savedRelayUrl] =
        await Promise.all([
          loadPersistedState(),
          desktop ? detectHardwareProfile() : Promise.resolve(store.hardware()),
          loadCloudApiKeySecure(),
          loadAllProviderApiKeys(CLOUD_PROVIDERS.map((p) => p.id)),
          desktop ? loadSearchApiKeySecure() : Promise.resolve(""),
          desktop ? loadGoogleGmailSession() : Promise.resolve(null),
          !desktop ? loadSavedRemoteDevices() : Promise.resolve({ devices: [], activeId: null }),
          desktop ? loadSavedCustomRelayUrl() : Promise.resolve(""),
        ]);
      if (disposed) return;
      batch(() => {
        store.hardware.set(hw);
        store.cloudProviderKeys.set(providerKeys);
        store.searchApiKey.set(searchKey);
        store.gmailSession.set(gmailSess);
        if (savedRemotes.devices.length > 0) {
          store.remoteDevices.set(savedRemotes.devices);
          store.activeRemoteDeviceId.set(savedRemotes.activeId);
        }
        if (savedRelayUrl) store.customRelayUrl.set(savedRelayUrl);
        hydrateAppStore(store, persisted, secureKey, (dir) => {
          void hooks.refreshWorkspaceFiles(dir);
        });
        if (store.routeTarget() === "cloud") {
          const activeProv = detectCloudProvider(
            store.cloudConfig().baseUrl,
            store.cloudProviderUrls(),
          );
          const provKey = activeProv ? (providerKeys[activeProv.id] ?? "").trim() : "";
          const mergedKey = store.cloudConfig().apiKey.trim() || provKey;
          if (mergedKey) {
            store.cloudConfig.set({ ...store.cloudConfig(), apiKey: mergedKey });
          } else if (!isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls())) {
            store.routeTarget.set("local");
          }
        }
        store.hydrated.set(true);
      });
      if (desktop) {
        void cleanupOldVoiceFiles();
        void cleanupOldSpillFiles();
        void import("../storage-maintenance")
          .then((m) => m.runStartupStorageMaintenance())
          .catch(() => undefined);
        void import("../cli-backend")
          .then((m) => m.detectInstalledCliAgents())
          .then((found) => {
            if (disposed) return;
            for (const cli of found) {
              if (cli.installed && cli.authStatus === "ready" && cli.discoveredModels.length > 0) {
                store.cloudProviderModels.update((prev) => ({
                  ...prev,
                  [cli.providerId]: cli.discoveredModels,
                }));
              }
            }
          })
          .catch(() => undefined);
      }
      if (desktop) {
        await Promise.all([
          hooks.refreshHealth(),
          hooks.refreshModelsAndGgufs(),
          hooks.loadMcpRegistry().catch(() => undefined),
          loadUserDiskSkills()
            .then((diskSkills) => {
              if (disposed || diskSkills.length === 0) return;
              store.customSkills.update((prev) => {
                const existingCmds = new Set(prev.map((s) => s.command.toLowerCase()));
                const fresh = diskSkills.filter((s) => !existingCmds.has(s.command.toLowerCase()));
                return fresh.length > 0 ? [...prev, ...fresh] : prev;
              });
            })
            .catch(() => undefined),
        ]);
      }

      if (disposed) return;
      if (desktop && store.chromeMcpAutoConnect() && !isChromeMcpConnected()) {
        void connectChromeMcp(() => store.chromeMcpConn.set(null))
          .then((conn) => {
            if (!disposed) store.chromeMcpConn.set(conn);
          })
          .catch(() => undefined);
      }

      if (desktop && store.gatewayAutoStart() && !store.gatewayRunning() && hooks.autoStartGateway) {
        void hooks.autoStartGateway().catch((err) => {
          showNotice(err instanceof Error ? err.message : String(err));
        });
      }

      if (
        !disposed &&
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
          void hooks.startModel(preferred).then(() => {
            void restoreKvSlot(store.baseUrl(), `stoa-${preferred.id}.bin`).catch(() => undefined);
          });
        }
      }
    })();
  });

  // 2. Lazy-load JSONL messages when switching to an older unloaded session
  effect(() => {
    const active = store.activeSession();
    if (!active || active.messagesLoaded !== false || active.loadError) return;
    const targetId = active.id;
    let cancelled = false;
    cleanup(() => {
      cancelled = true;
    });
    void hydrateSessionMessages(targetId)
      .then((msgs) => {
        if (cancelled) return;
        store.sessions.update((list) =>
          list.map((s) =>
            s.id === targetId && s.messagesLoaded === false
              ? { ...s, messages: msgs, messagesLoaded: true }
              : s,
          ),
        );
      })
      .catch(() => {
        if (cancelled) return;
        store.sessions.update((list) =>
          list.map((s) =>
            s.id === targetId && s.messagesLoaded === false ? { ...s, loadError: true } : s,
          ),
        );
        showNotice(tr(store.locale(), "notices.threadReadFailed"));
      });
  });

  onStorageProblem((problem) => {
    const now = Date.now();
    if (problem === "save-failed" && now - lastSaveFailureNoticeAt < SAVE_FAILURE_NOTICE_MS) return;
    if (problem === "save-failed") lastSaveFailureNoticeAt = now;
    showNotice(
      tr(
        store.locale(),
        problem === "save-failed"
          ? "notices.saveFailed"
          : problem === "read-failed"
            ? "notices.threadReadFailed"
            : "notices.indexRecovered",
      ),
    );
  });

  // 3. Debounced persistence, checkpointed at a fixed pace during long agent turns
  effect(() => {
    if (!store.hydrated()) return;
    const payload = snapshotAppStore(store);
    const delay = store.isGenerating()
      ? Math.max(SAVE_DEBOUNCE_MS, lastSaveAt + CHECKPOINT_INTERVAL_MS - Date.now())
      : SAVE_DEBOUNCE_MS;
    const timer = setTimeout(() => {
      lastSaveAt = Date.now();
      void savePersistedState(payload);
    }, delay);
    cleanup(() => clearTimeout(timer));
  });

  // 4. Animated progress dots while generating
  effect(() => {
    if (!store.isGenerating()) {
      store.progressStep.set(0);
      return;
    }
    const id = setInterval(() => store.progressStep.update((n) => (n + 1) % 3), 360);
    cleanup(() => clearInterval(id));
  });

  // 5. Scheduled Tasks ticker (checks every 60s when idle)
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
      hooks.sendPrompt(due.prompt);
    }, 60_000);
    cleanup(() => clearInterval(id));
  });

  // 6. Live RSS memory monitor while local engine is running
  effect(() => {
    if (!desktop || !store.runningModelId()) {
      store.engineRssMb.set(null);
      return;
    }
    let disposed = false;
    let inFlight = false;
    const poll = () => {
      if (disposed || inFlight) return;
      inFlight = true;
      void getEngineRssMb()
        .then((mb) => {
          if (!disposed && store.runningModelId()) store.engineRssMb.set(mb);
        })
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const id = setInterval(poll, 5000);
    cleanup(() => {
      disposed = true;
      clearInterval(id);
    });
  });

  // 7. Background sleep auto-unload (after 2m hidden)
  let unloadInFlight = false;
  effect(() => {
    if (!desktop || hooks.mainWindowOpen() || !store.backgroundMode()) return;
    const timer = setTimeout(() => {
      if (!unloadInFlight && !hooks.mainWindowOpen() && store.runningModelId() && !store.isGenerating()) {
        unloadInFlight = true;
        const unloadedId = store.runningModelId();
        void saveKvSlot(store.baseUrl(), `stoa-${unloadedId}.bin`)
          .catch(() => undefined)
          .finally(() => {
            unloadInFlight = false;
            if (!hooks.mainWindowOpen() && !store.isGenerating() && store.runningModelId() === unloadedId) {
              hooks.setIdleUnloadedModelId(unloadedId);
              hooks.stopEngine();
            }
          });
      }
    }, 120_000);
    cleanup(() => clearTimeout(timer));
  });

  // 8. Idle auto-unload (configurable idleUnloadMins)
  effect(() => {
    const mins = store.idleUnloadMins();
    if (!desktop || mins <= 0) return;
    const id = setInterval(() => {
      if (
        !unloadInFlight &&
        store.runningModelId() &&
        !store.isGenerating() &&
        Date.now() - hooks.getLastActivityAt() >= mins * 60_000
      ) {
        unloadInFlight = true;
        void (async () => {
          const unloadedId = store.runningModelId();
          try {
            await saveKvSlot(store.baseUrl(), `stoa-${unloadedId}.bin`).catch(() => undefined);
            if (!store.isGenerating() && store.runningModelId() === unloadedId) {
              hooks.setIdleUnloadedModelId(unloadedId);
              hooks.stopEngine();
              showNotice(tr(store.locale(), "notices.idleUnloaded", { mins }));
            }
          } finally {
            unloadInFlight = false;
          }
        })();
      }
    }, 30_000);
    cleanup(() => clearInterval(id));
  });

  // 9. Desktop -> Gateway Remote Companion state push (delta streaming + 180ms throttle)
  // The workspace follows the active thread, however it was opened
  effect(() => {
    const id = store.activeSessionId();
    untracked(() => {
      const dir = store.sessions().find((s) => s.id === id)?.workspaceDir;
      if (!dir || dir === store.workspaceDir()) return;
      store.workspaceDir.set(dir);
      void hooks.refreshWorkspaceFiles(dir);
    });
  });

  effect(() => setCloudVoiceEnabled(store.cloudVoice()));

  const REMOTE_PUSH_INTERVAL_MS = 180;
  let lastRemotePushAt = 0;
  let remotePushTimer: ReturnType<typeof setTimeout> | null = null;
  let cachedRemoteSessionsRef: ReturnType<AppStore["sessions"]> | null = null;
  let cachedRemoteSessionsSnap: NonNullable<RemoteDesktopSnapshot["sessions"]> = [];
  let sessionsRev = 0;
  let lastSentSessionsRev = -1;
  const buildRemoteSnapshot = (): RemoteDesktopSnapshot => {
    const pending = store.pendingApproval();
    const rawSessions = store.sessions();
    if (rawSessions !== cachedRemoteSessionsRef) {
      cachedRemoteSessionsRef = rawSessions;
      sessionsRev += 1;
      cachedRemoteSessionsSnap = rawSessions.slice(0, 20).map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        messages: s.messages.slice(-40).map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          reasoning: m.reasoning,
          modelName: m.modelName,
          metrics: m.metrics
            ? { predTps: m.metrics.predTps, wallMs: m.metrics.wallMs }
            : undefined,
          sources: m.sources?.slice(0, 6),
          toolCalls: m.toolCalls?.map((tc) => ({
            id: tc.id,
            name: tc.name,
            args: tc.args,
            result: tc.result?.slice(0, 800),
          })),
        })),
      }));
    }
    // Build live list of downloaded Local GGUFs + authorized CLI / Cloud models on Desktop
    const availableModels: RemoteAvailableModel[] = [];
    const curTarget = store.routeTarget();
    const curRunId = store.runningModelId();
    const cached = store.cachedModels();
    for (const m of store.allModels()) {
      if (!cached[m.id] && curRunId !== m.id) continue;
      availableModels.push({
        id: `local:${m.id}`,
        label: m.name,
        provider: "Local",
        kind: "local",
        active: curTarget === "local" && curRunId === m.id,
        loaded: curRunId === m.id,
      });
    }
    const keys = store.cloudProviderKeys();
    const urls = store.cloudProviderUrls();
    const fetchedModels = store.cloudProviderModels();
    const curCloud = store.cloudConfig();
    const nowMs = Date.now();
    const providerHealth: RemoteProviderHealth[] = [];
    const localStats = getProviderHealth("local", nowMs);
    if (availableModels.length > 0 || localStats.requestsToday > 0) {
      providerHealth.push({
        id: "local",
        label: "Local GGUF",
        kind: "local",
        healthy: localStats.cooldownUntil <= nowMs,
        cooldownSec:
          localStats.cooldownUntil > nowMs
            ? Math.ceil((localStats.cooldownUntil - nowMs) / 1000)
            : undefined,
        requestsToday: localStats.requestsToday,
        lastLatencyMs: localStats.lastLatencyMs,
        lastError: localStats.lastError,
      });
    }
    const readyClis = readyCliProviderIds();
    const cliChecked = cliDetectionDone();
    for (const prov of CLOUD_PROVIDERS) {
      const isCli = prov.baseUrl.startsWith("cli://");
      if (isCli) {
        const isReady = readyClis[prov.id] === true;
        const isCurrentFallback = !cliChecked && curCloud.baseUrl === prov.baseUrl;
        if (!isReady && !isCurrentFallback) continue;
      } else {
        const hasKey = Boolean(keys[prov.id]?.trim());
        const hasUrl = Boolean((prov.isCustom || prov.allowEmptyKey) && urls[prov.id]?.trim());
        if (!hasKey && !hasUrl) continue;
      }
      const st = getProviderHealth(prov.id, nowMs);
      providerHealth.push({
        id: prov.id,
        label: prov.label,
        kind: isCli ? "cli" : "cloud",
        healthy: st.cooldownUntil <= nowMs && st.consecutiveFailures === 0,
        cooldownSec:
          st.cooldownUntil > nowMs ? Math.ceil((st.cooldownUntil - nowMs) / 1000) : undefined,
        requestsToday: st.requestsToday,
        lastLatencyMs: st.lastLatencyMs,
        lastError: st.lastError,
      });
      const list = fetchedModels[prov.id]?.length ? fetchedModels[prov.id] : prov.models;
      for (const modelName of list.slice(0, 6)) {
        availableModels.push({
          id: `cloud:${prov.id}:${modelName}`,
          label: modelName,
          provider: prov.label,
          kind: isCli ? "cli" : "cloud",
          active:
            curTarget === "cloud" &&
            curCloud.model === modelName &&
            (curCloud.baseUrl === (urls[prov.id]?.trim() || prov.baseUrl) ||
              (isCli && curCloud.baseUrl === prov.baseUrl)),
        });
      }
    }

    const usage = getDailyUsageSummary(nowMs);
    const activeSess = store.activeSession();
    const lastAssist = activeSess.messages
      .slice()
      .reverse()
      .find((m) => m.role === "assistant");
    const runningTool = lastAssist?.toolCalls?.slice().reverse().find((tc) => tc.result === undefined);
    const overlay = store.streamingOverlay();
    const activeToolLabel = !store.isGenerating()
      ? ""
      : pending
        ? pending.req.toolName
        : runningTool
          ? runningTool.name
          : overlay?.reasoning && !overlay.content
            ? "thinking"
            : "";
    const mcpServerCount =
      store.mcpRegistryConns().length +
      (store.mcpConn() ? 1 : 0) +
      (store.chromeMcpConn() ? 1 : 0);

    const includeSessions = sessionsRev !== lastSentSessionsRev;
    lastSentSessionsRev = sessionsRev;
    return {
      sessionsRev,
      modelName: store.currentModelDisplay(),
      autoRoute: store.autoRoute(),
      routeTarget: curTarget,
      availableModels,
      providerHealth,
      dailyUsage: {
        localRequests: usage.localRequests,
        cloudRequests: usage.cloudRequests,
        localOutputTokens: usage.localOutputTokens,
        cloudOutputTokens: usage.cloudOutputTokens,
        estimatedLocalSavedUsd: usage.estimatedLocalSavedUsd,
      },
      workspaceDir: store.workspaceDir(),
      permissionMode: store.permissionMode(),
      webSearchEnabled: store.webSearchEnabled(),
      enableThinking: store.enableThinking(),
      engineRssMb: store.engineRssMb(),
      contextOccupancyLabel: store.contextOccupancyLabel(),
      activeToolLabel,
      mcpServerCount,
      isGenerating: store.isGenerating(),
      activeSessionId: store.activeSessionId(),
      streamingOverlay: overlay,
      pendingApproval: pending
        ? {
            id: pending.id,
            toolName: pending.req.toolName,
            summary: pending.req.summary,
            detail: pending.req.detail,
            riskLevel: pending.req.riskLevel,
            riskReason: pending.req.riskReason,
          }
        : null,
      ...(includeSessions ? { sessions: cachedRemoteSessionsSnap } : {}),
    };
  };
  // Every signal the snapshot reads. The effect only watches them; the snapshot itself is built when it is sent.
  const remoteSnapshotSources: Array<() => unknown> = [
    store.pendingApproval,
    store.sessions,
    store.activeSessionId,
    store.streamingOverlay,
    store.isGenerating,
    store.allModels,
    store.cachedModels,
    store.runningModelId,
    store.currentModelDisplay,
    store.routeTarget,
    store.autoRoute,
    store.cloudConfig,
    store.cloudProviderKeys,
    store.cloudProviderUrls,
    store.cloudProviderModels,
    readyCliProviderIds,
    cliDetectionDone,
    providerHealthVersion,
    store.workspaceDir,
    store.permissionMode,
    store.webSearchEnabled,
    store.enableThinking,
    store.engineRssMb,
    store.contextOccupancyLabel,
    store.mcpRegistryConns,
    store.mcpConn,
    store.chromeMcpConn,
  ];
  effect(() => {
    if (!desktop || !store.gatewayRunning() || !store.phoneAccess()) {
      if (remotePushTimer) clearTimeout(remotePushTimer);
      remotePushTimer = null;
      lastSentSessionsRev = -1;
      return;
    }
    for (const read of remoteSnapshotSources) read();
    if (remotePushTimer) return;
    const wait = Math.max(0, REMOTE_PUSH_INTERVAL_MS - (Date.now() - lastRemotePushAt));
    remotePushTimer = setTimeout(() => {
      remotePushTimer = null;
      lastRemotePushAt = Date.now();
      pushRemoteDesktopState(buildRemoteSnapshot());
    }, wait);
  });

  // 9b. Hot-reload Local Gateway router config whenever Cloud/Auto-Router/Failover changes
  effect(() => {
    if (!desktop || !store.gatewayRunning()) return;
    providerHealthVersion();
    const cc = store.cloudConfig();
    const keys = store.cloudProviderKeys();
    const urls = store.cloudProviderUrls();
    const models = store.cloudProviderModels();
    store.providerFailoverOrder();
    const fallbacks = buildCompliantFailoverCandidates({
      primaryBaseUrl: cc.baseUrl,
      primaryModel: cc.model,
      providerKeys: keys,
      providerUrls: urls,
      providerModels: models,
    });
    pushGatewayRouterConfig({
      cloudUpstream: cc.baseUrl,
      cloudApiKey: cc.apiKey,
      cloudModel: cc.model,
      autoRoute: store.autoRoute(),
      failoverCandidates: fallbacks.map((c) => ({
        baseUrl: c.baseUrl,
        apiKey: c.apiKey,
        model: c.model,
        label: c.label,
      })),
    });
  });

  // 10. Mobile Companion -> Desktop live sync (WebSocket Hibernation for relay, HTTP poll for LAN)
  let wasPaired = false;
  effect(() => {
    store.remoteRetryNonce();
    const cfg = store.remoteDesktop();
    if (desktop || !cfg) {
      if (wasPaired) {
        // What the desktop was doing would otherwise look like this phone's own running reply
        batch(() => {
          store.isGenerating.set(false);
          store.generatingSessionId.set(null);
          store.streamingOverlay.set(null);
          store.pendingApproval.set(null);
        });
        wasPaired = false;
      }
      store.remoteConnected.set(false);
      store.remoteLastError.set("");
      return;
    }
    store.remoteLastError.set("");
    wasPaired = true;

    let lastAppliedSessionsRev = -1;
    let answeredApprovalId = "";
    const applySnapshot = (st: RemoteDesktopSnapshot | null) => {
      if (!st) return;
      const wasGenerating = store.isGenerating();
      const curPending = store.pendingApproval();
      // A snapshot taken before the desktop received our answer still lists the answered request
      const incoming = st.pendingApproval?.id === answeredApprovalId ? null : st.pendingApproval;
      const samePending = Boolean(incoming) && curPending?.id === incoming?.id;
      batch(() => {
        store.isGenerating.set(st.isGenerating);
        store.generatingSessionId.set(st.isGenerating ? st.activeSessionId : null);
        store.streamingOverlay.set(st.streamingOverlay);
        if (st.modelName) store.remoteModelName.set(st.modelName);
        if (typeof st.autoRoute === "boolean") store.remoteAutoRoute.set(st.autoRoute);
        if (Array.isArray(st.availableModels)) {
          store.remoteAvailableModels.set(st.availableModels);
        }
        if (Array.isArray(st.providerHealth)) {
          store.remoteProviderHealth.set(st.providerHealth);
        }
        if (st.dailyUsage) store.remoteDailyUsage.set(st.dailyUsage);
        store.remoteWorkspaceDir.set(st.workspaceDir || "");
        if (
          st.permissionMode === "readonly" ||
          st.permissionMode === "ask" ||
          st.permissionMode === "auto"
        ) {
          store.remotePermissionMode.set(st.permissionMode);
        }
        if (typeof st.webSearchEnabled === "boolean") {
          store.remoteWebSearchEnabled.set(st.webSearchEnabled);
        }
        if (typeof st.enableThinking === "boolean") {
          store.remoteEnableThinking.set(st.enableThinking);
        }
        if (st.engineRssMb !== undefined) store.remoteEngineRssMb.set(st.engineRssMb);
        if (typeof st.contextOccupancyLabel === "string") {
          store.remoteContextLabel.set(st.contextOccupancyLabel);
        }
        store.remoteActiveToolLabel.set(st.activeToolLabel || "");
        if (typeof st.mcpServerCount === "number") store.remoteMcpCount.set(st.mcpServerCount);
        const revChanged =
          typeof st.sessionsRev !== "number" || st.sessionsRev !== lastAppliedSessionsRev;
        if (Array.isArray(st.sessions) && st.sessions.length > 0 && revChanged) {
          if (typeof st.sessionsRev === "number") lastAppliedSessionsRev = st.sessionsRev;
          mirrorRemoteSessions(
            store,
            st.sessions.map((s) => ({
              id: s.id,
              title: s.title,
              updatedAt: s.updatedAt,
              messages: s.messages.map((m) => ({
                id: m.id,
                role: m.role,
                content: m.content,
                reasoning: m.reasoning,
                modelName: m.modelName,
                sources: m.sources,
                metrics: m.metrics
                  ? {
                      predTps: m.metrics.predTps,
                      wallMs: m.metrics.wallMs ?? 0,
                    }
                  : undefined,
                toolCalls: m.toolCalls,
              })),
              messagesLoaded: true,
            })),
            st.activeSessionId,
          );
        }
        if (incoming && !samePending) {
          store.pendingApproval.set({
            id: incoming.id,
            req: incoming,
            resolve: (outcome) => {
              store.pendingApproval.set(null);
              answeredApprovalId = incoming.id;
              void sendRemoteApproval(cfg, incoming.id, outcome.decision, outcome.feedback).catch((err) => {
                answeredApprovalId = "";
                showNotice(err instanceof Error ? err.message : String(err));
              });
            },
          });
        } else if (!incoming && curPending) {
          store.pendingApproval.set(null);
        }
      });
      if (wasGenerating && !st.isGenerating) {
        const activeSession = (st.sessions ?? store.sessions()).find((s) => s.id === st.activeSessionId);
        const lastAssistant = activeSession?.messages
          .slice()
          .reverse()
          .find((m) => m.role === "assistant");
        pushAppNotification({
          category: "reply",
          title: tr(store.locale(), "notifications.remoteReplyDone", {
            title: activeSession?.title ?? "Stoa",
          }),
          body: (lastAssistant?.content ?? "").slice(0, 140),
          sessionId: st.activeSessionId,
          osNotify: true,
        });
      }
      if (incoming && !samePending) {
        pushAppNotification({
          category: "approval",
          title: tr(store.locale(), "notifications.remoteApprovalWaiting", {
            tool: incoming.toolName,
          }),
          body: incoming.summary,
          sessionId: st.activeSessionId,
          osNotify: true,
        });
      }
    };

    if (isRelayRoomUrl(cfg.url) && typeof WebSocket !== "undefined") {
      let sawDisconnect = false;
      const disconnect = connectRemoteDesktopWs(cfg, {
        onStatus: (online, st) => {
          store.remoteConnected.set(online);
          applySnapshot(st);
        },
        onConnectionChange: (connected) => {
          if (!connected) {
            sawDisconnect = true;
            store.remoteConnected.set(false);
            store.remoteRttMs.set(null);
            return;
          }
          // Measure initial or reconnected RTT + delta-sync
          void fetchRemoteDesktopStatus(cfg)
            .then((res) => {
              if (res.rttMs) store.remoteRttMs.set(res.rttMs);
              if (!sawDisconnect) return;
              sawDisconnect = false;
              if (!res.ok || !res.state) return;
              // The socket delivers the current state; this copy may be older and only feeds the notice
              store.remoteConnected.set(true);
              const hasPending = Boolean(res.state.pendingApproval);
              pushAppNotification({
                category: hasPending ? "approval" : "system",
                title: tr(
                  store.locale(),
                  hasPending
                    ? "notifications.remoteReconnectedPending"
                    : "notifications.remoteReconnected",
                  { name: cfg.name },
                ),
                body: res.state.pendingApproval?.summary ?? "",
                sessionId: res.state.activeSessionId,
                osNotify: hasPending,
              });
            })
            .catch(() => undefined);
        },
        onRevoked: (reason) => {
          store.remoteConnected.set(false);
          store.remoteLastError.set(
            tr(
              store.locale(),
              reason === "revoked" ? "mobileNav.errorRevoked" : "mobileNav.errorTokenExpired",
            ),
          );
          showNotice(
            tr(
              store.locale(),
              reason === "revoked" ? "notices.remoteRevoked" : "notices.remoteUnauthorized",
              { name: cfg.name },
            ),
          );
        },
      });
      cleanup(disconnect);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (cancelled) return;
      let nextDelay = 1200;
      try {
        const res = await fetchRemoteDesktopStatus(cfg);
        if (cancelled) return;
        store.remoteConnected.set(true);
        store.remoteLastError.set("");
        if (res.rttMs) store.remoteRttMs.set(res.rttMs);
        applySnapshot(res.state);
        if (res.state?.isGenerating) nextDelay = 350;
      } catch (err) {
        if (!cancelled) store.remoteConnected.set(false);
        if (err instanceof RemoteHttpError && (err.status === 401 || err.status === 403)) {
          cancelled = true;
          store.remoteLastError.set(
            tr(
              store.locale(),
              err.status === 403 ? "mobileNav.errorRevoked" : "mobileNav.errorTokenExpired",
            ),
          );
          showNotice(
            tr(
              store.locale(),
              err.status === 403 ? "notices.remoteRevoked" : "notices.remoteUnauthorized",
              { name: cfg.name },
            ),
          );
          return;
        }
        if (!cancelled) {
          const host = formatDisplayRemoteHost(cfg.url).host || cfg.url;
          store.remoteLastError.set(tr(store.locale(), "mobileNav.errorUnreachable", { host }));
        }
        nextDelay = 2500;
      }
      if (!cancelled) {
        timer = setTimeout(() => void poll(), nextDelay);
      }
    };
    void poll();
    cleanup(() => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    });
  });

  // 11. Mobile `stoa://pair?...` deep-link handler (1-tap pairing from WeChat / Notes / Safari)
  effect(() => {
    if (desktop || !hooks.onPairDeepLink) return;
    let unsub: (() => void) | undefined;
    try {
      unsub = UrlScheme.on("open", (e) => {
        const parsed = parseStoaUrl(e.url);
        if (parsed.action === "pair") {
          hooks.onPairDeepLink?.(e.url);
        }
      });
    } catch {
      // ignore in headless test runner
    }
    cleanup(() => {
      try {
        unsub?.();
      } catch {
        // ignore
      }
    });
  });

  // 12. Desktop Per-Session LRU KV Slot auto-caching (max 3 warm local threads)
  const kvSlots = new SessionKvSlotManager(3);
  let lastKvSessionId: string | null = null;
  let lastKvSessionHadMessages = false;
  effect(() => {
    const sid = store.activeSessionId();
    const isLocalReady =
      desktop &&
      store.routeTarget() === "local" &&
      store.status().state === "online" &&
      store.cachePrompt() &&
      !store.isGenerating();
    const currentHasMessages = (store.activeSession()?.messages?.length ?? 0) > 0;
    if (!isLocalReady) {
      lastKvSessionId = sid;
      lastKvSessionHadMessages = currentHasMessages;
      return;
    }
    if (lastKvSessionId && lastKvSessionId !== sid) {
      const prevId = lastKvSessionId;
      const prevHadMsgs = lastKvSessionHadMessages;
      void kvSlots.switchSession({
        baseUrl: store.baseUrl(),
        fromSessionId: prevId,
        fromHasMessages: prevHadMsgs,
        toSessionId: sid,
      });
    }
    lastKvSessionId = sid;
    lastKvSessionHadMessages = currentHasMessages;
  });
}
