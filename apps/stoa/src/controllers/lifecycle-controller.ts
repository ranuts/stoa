import type { ShowNotice } from "../notice-duration";
import * as fs from "fs/promises";
import { batch, cleanup, computed, effect, lifecycle, Storage, untracked, UrlScheme } from "nsh";
import { cliDetectionDone, cliSessionForNext, cliModelInfo, cliOwnModes, isOlderCliModel, parseCliBaseUrl, prepareCli, providerModelName, quickProviderModels, readyCliProviderIds } from "../cli-backend";
import { registerCliStatus } from "../store/cli-status";
import { createCloudKeys } from "../store/cloud-keys";
import { configureDeclinedParamStore, restoreKvSlot, saveKvSlot } from "../inference/client";
import { CLOUD_PROVIDERS } from "../inference/cloud-presets";
import { getEngineRssMb } from "../inference/engine";
import { detectHardwareProfile } from "../inference/fit";
import {
  pushGatewayRouterConfig,
  pushRemoteDesktopState,
  pushScreenAccess,
  relayMessageLimit,
  type RemoteAvailableModel,
  type RemoteDesktopSnapshot,
  type RemoteProviderHealth,
} from "../gateway";
import { loadGoogleGmailSession } from "../gmail";
import { type I18nKey, tr } from "../i18n";
import { approvalQuestion } from "../components/task/approval-text";
import { SessionKvSlotManager } from "../inference/kv-cache";
import { markNotificationRead, notifyUser } from "../notifications";
import {
  buildCompliantFailoverCandidates,
  getDailyUsageSummary,
  getProviderHealth,
  providerHealthVersion,
} from "../inference/provider-pool";
import {
  confirmShownPrompts,
  connectRemoteDesktopWs,
  fetchRemoteDesktopStatus,
  type HeldRemoteState,
  formatDisplayRemoteHost,
  isRelayRoomUrl,
  loadSavedCustomRelayUrl,
  loadSavedRemoteDevices,
  RemoteHttpError,
  requestRemoteSession,
  sendRemoteAnswer,
  sendRemoteApproval,
  setRemoteLocale,
} from "../remote-client";
import { loadPushAddressSecure, loadSearchApiKeySecure } from "../keychain";
import { pushAddress } from "../push";
import { connectChromeMcp, isChromeMcpConnected } from "../mcp-stdio";
import process from "process";
import type { PendingApprovalState } from "../harness/approvals";
import type { PendingAskUserState } from "../harness/approvals";
import type { ModelSpec } from "../inference/models";
import type { Session } from "../types";
import { detectPlatform } from "../platform";
import { phoneFolders, isReadonlyLocked, mayPhoneChoose } from "./phone-limits";
import { runScheduler } from "./scheduler";
import { lastReply } from "../task-state";
import { loadBundledSkills, loadUserDiskSkills } from "../skills-loader";
import {
  isStorageBlocked,
  hydrateSessionMessages,
  loadPersistedState,
  onStorageProblem,
  onThreadDeleted,
  onThreadsRestored,
  savePersistedState,
  type StorageProblem,
  LOADED_THREAD_LIMIT,
} from "../storage";
import {
  hydrateAppStore,
  makeSession,
  titleOf,
  mirrorRemoteSessions,
  showOwnWork,
  snapshotAppStore,
  trackPersistedStoreSignals,
  type AppStore,
  type WaitingPrompt,
  releaseIdleThreads,
} from "../store/useAppStore";
import { clockGapOf, fitSnapshot, OPEN_WORK_MS, createSessionsGate, toRemoteSessions, withRunningThreads } from "../remote-sessions";
import { cleanupOldSpillFiles } from "../harness/tools/sandbox";
import { remoteProblemText } from "./remote-bridge";
import { parseStoaUrl } from "../url-handler";
import { cleanupOldVoiceFiles } from "../voice";
import { setCloudVoiceEnabled } from "../voice-tts";

const STORAGE_NOTICES: Record<StorageProblem, I18nKey> = {
  "save-failed": "notices.saveFailed",
  "thread-too-large": "notices.threadTooLarge",
  "read-failed": "notices.threadReadFailed",
  "newer-version": "notices.savedByNewer",
  "index-restored": "notices.indexRestored",
  "index-recovered": "notices.indexRecovered",
};

export interface AppLifecycleHooks {
  desktop: boolean;
  store: AppStore;
  mainWindowOpen: () => boolean;
  getLastActivityAt: () => number;
  setIdleUnloadedModelId: (id: string | null) => void;
  waitingEntries: () => readonly WaitingPrompt[];
  showNotice: ShowNotice;
  /** The user is looking at this thread right now, so it needs no notification. */
  isShowingThread: (sessionId: string) => boolean;
  refreshWorkspaceFiles: (dir: string) => Promise<void>;
  refreshHealth: () => Promise<void>;
  refreshModelsAndGgufs: () => Promise<void>;
  loadMcpRegistry: () => Promise<void>;
  startModel: (spec: ModelSpec, opts?: { background?: boolean }) => Promise<void>;
  autoStartGateway?: () => Promise<void>;
  stopEngine: () => void;
  sendPrompt: (text: string, sessionId?: string) => void;
  /** Closes the dialogs of this device's own reply. */
  cancelPendingPrompts?: () => void;
  /** What was sent while the app was starting can go out now. */
  onLaunched?: () => void;
  onPairDeepLink?: (rawUrl: string) => void;
}

const SAVE_DEBOUNCE_MS = 350;
const CHECKPOINT_INTERVAL_MS = 3000;
/** A thread file is written whole, so a large one is written less often while it is being answered. */
const LARGE_CHECKPOINT_INTERVAL_MS = 10_000;
const LARGE_THREAD_CHARS = 2_000_000;
const SAVE_FAILURE_NOTICE_MS = 60_000;

function charsOf(session: Session): number {
  return session.messages.reduce(
    (sum, m) =>
      sum +
      m.content.length +
      (m.reasoning?.length ?? 0) +
      (m.images ?? []).reduce((n, image) => n + image.dataUrl.length, 0) +
      (m.toolCalls ?? []).reduce((n, call) => n + call.args.length + (call.result?.length ?? 0), 0),
    0,
  );
}

/**
 * Registers all background/lifecycle effects extracted from App.tsx:
 * launch hydration, debounced persistence, lazy thread loading, scheduled
 * tasks ticker, live RSS monitor, and background/idle KV-saving auto-unload.
 */
export function registerAppLifecycle(hooks: AppLifecycleHooks): { saveNow: () => Promise<void> } {
  const { desktop, store, showNotice } = hooks;
  let lastSaveAt = 0;
  let lastSaveFailureNoticeAt = 0;
  /** The pause between two saves during a reply. */
  const checkpointPause = (): number =>
    untracked(() => {
      const running = store.ownWork().runningIds;
      const isLarge = store.sessions().some((s) => running.includes(s.id) && charsOf(s) > LARGE_THREAD_CHARS);
      return isLarge ? LARGE_CHECKPOINT_INTERVAL_MS : CHECKPOINT_INTERVAL_MS;
    });
  const cloudKeys = createCloudKeys(store, showNotice);
  /** Kept over a lost connection, during which a report may have come. */
  const seenReports = new Set<string>();
  /** The computer's app since its last start, which knows nothing of requests made before. */
  let computerRun = "";
  store.isLaunching.set(true);
  const finishLaunch = () => {
    if (!untracked(store.isLaunching)) return;
    store.isLaunching.set(false);
    hooks.onLaunched?.();
  };

  // 1. Hydrate persisted state + hardware + Keychain + MCP Registry + Auto-Start
  effect(() => {
    let disposed = false;
    cleanup(() => {
      disposed = true;
      cloudKeys.dispose();
    });
    void (async () => {
      const persistedRead = loadPersistedState();
      // A phone's threads give way to those of a paired computer, so it has to know both
      const remotesRead = desktop
        ? Promise.resolve({ devices: [], activeId: null })
        : loadSavedRemoteDevices();
      const keysRead = cloudKeys.read();
      const searchKeyRead = desktop ? loadSearchApiKeySecure().catch(() => "") : Promise.resolve("");
      const servicesRead = Promise.all([
        desktop ? detectHardwareProfile() : Promise.resolve(store.hardware()),
        desktop ? loadGoogleGmailSession() : Promise.resolve(null),
        desktop ? loadSavedCustomRelayUrl() : Promise.resolve(""),
        Storage.getItem("stoa_declined_params_v1").catch(() => null),
      ]);
      // Awaited below; until then a failure must not count as unhandled
      servicesRead.catch(() => undefined);
      keysRead.catch(() => undefined);

      const [persisted, savedRemotes] = await Promise.all([persistedRead, remotesRead]);
      if (disposed) return;
      // The saved threads show as soon as they are read; the keychain can take seconds longer.
      // Saving starts with `hydrated`, so the whole list has to be in the store by then.
      batch(() => {
        if (savedRemotes.devices.length > 0) {
          store.remoteDevices.set(savedRemotes.devices);
          store.activeRemoteDeviceId.set(savedRemotes.activeId);
        }
        hydrateAppStore(store, persisted, (dir) => {
          void hooks.refreshWorkspaceFiles(dir);
        });
        store.hydrated.set(true);
      });
      const [searchKey] = await Promise.all([searchKeyRead, keysRead]);
      if (disposed) return;
      cloudKeys.applyAtLaunch();
      if (desktop) {
        void loadPushAddressSecure()
          .then((address) => pushAddress.set(address))
          .catch(() => undefined);
      }
      // What waits is answered next, and without this key it would ask to set up web search
      store.searchApiKey.set(searchKey);
      finishLaunch();

      const [hw, gmailSess, savedRelayUrl, declinedRaw] = await servicesRead;
      if (disposed) return;
      let declinedSnapshot: Record<string, string[]> | null = null;
      if (declinedRaw) {
        try {
          const parsed = JSON.parse(declinedRaw) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            declinedSnapshot = parsed as Record<string, string[]>;
          }
        } catch {
          // ignore malformed cache
        }
      }
      configureDeclinedParamStore({
        load: () => declinedSnapshot,
        save: (snapshot) => {
          declinedSnapshot = snapshot;
          void Storage.setItem("stoa_declined_params_v1", JSON.stringify(snapshot)).catch(
            () => undefined,
          );
        },
      });
      batch(() => {
        store.hardware.set(hw);
        store.gmailSession.set(gmailSess);
        if (savedRelayUrl) store.customRelayUrl.set(savedRelayUrl);
      });
      if (desktop) {
        void cleanupOldVoiceFiles();
        void cleanupOldSpillFiles();
        void import("../storage-maintenance")
          .then((m) => m.runStartupStorageMaintenance())
          .catch(() => undefined);
      }
      if (desktop) {
        // A service that is offline or still downloads takes up to a minute; nothing below needs one
        void hooks.loadMcpRegistry().catch(() => undefined);
        await Promise.all([
          hooks.refreshHealth(),
          hooks.refreshModelsAndGgufs(),
          loadUserDiskSkills()
            .then((diskSkills) => {
              if (disposed) return;
              const bundledSkills = loadBundledSkills();
              store.customSkills.update((prev) => {
                const base = prev.filter(
                  (s) => !s.id.startsWith("skill-user-") && !s.id.startsWith("skill-builtin-"),
                );
                const seenCmds = new Set(base.map((s) => s.command.toLowerCase()));
                const merged = [...base];
                for (const sk of [...bundledSkills, ...diskSkills]) {
                  const key = sk.command.toLowerCase();
                  if (!seenCmds.has(key)) {
                    seenCmds.add(key);
                    merged.push(sk);
                  }
                }
                return merged;
              });
            })
            .catch(() => undefined),
        ]);
      }

      if (disposed) return;
      // Only now the saved keys, the downloaded models and a running engine are known
      if (persisted === null && !isStorageBlocked()) store.isFirstUse.set(true);
      if (desktop && store.chromeMcpAutoConnect() && !isChromeMcpConnected()) {
        void connectChromeMcp(() => store.chromeMcpConn.set(null))
          .then((conn) => {
            if (!disposed) store.chromeMcpConn.set(conn);
          })
          .catch(() => undefined);
      }

      if (desktop && store.gatewayAutoStart() && !store.gatewayRunning() && hooks.autoStartGateway) {
        void hooks.autoStartGateway().catch((err) => {
          showNotice(err instanceof Error ? err.message : String(err), true);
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
          void hooks.startModel(preferred, { background: true });
        }
      }
    })().finally(finishLaunch);
  });

  // 1b. What may have changed while the user was in another app
  effect(() => {
    if (store.hydrated() && lifecycle() === "active") cloudKeys.retryIfDue();
  });
  if (desktop) registerCliStatus(store);

  // 2. Lazy-load JSONL messages when switching to an older unloaded session
  let requestedThreadId = "";
  /** Asked for once each time it is opened: phones that show different threads would otherwise take turns for ever. */
  let askedOpenId = "";
  effect(() => {
    const active = store.activeSession();
    if (!active || active.loadError) return;
    const targetId = active.id;
    const remoteCfg = desktop ? null : store.remoteDesktop();
    if (askedOpenId !== targetId) askedOpenId = "";
    if (active.messagesLoaded !== false) {
      requestedThreadId = "";
      const isPartial = store.remoteCuts()[targetId]?.isPartial;
      // The computer sends the text of one reply: of the thread a phone opened last
      const lacksText = store.isOpenRunning() && store.runningIds().length > 1;
      if (!remoteCfg || !(isPartial || lacksText) || askedOpenId || !store.remoteConnected()) return;
      askedOpenId = targetId;
      void requestRemoteSession(remoteCfg, targetId).catch(() => {
        askedOpenId = "";
      });
      return;
    }
    if (remoteCfg && store.localThreadsStash()) {
      if (!store.remoteConnected()) requestedThreadId = "";
      if (!store.remoteConnected() || requestedThreadId === targetId) return;
      requestedThreadId = targetId;
      askedOpenId = targetId;
      void requestRemoteSession(remoteCfg, targetId).catch(() => {
        requestedThreadId = "";
      });
      return;
    }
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
        showNotice(tr(store.locale(), "notices.threadReadFailed"), true);
      });
  });

  onStorageProblem((problem, title = "") => {
    const now = Date.now();
    const isUnsaved = problem === "save-failed" || problem === "thread-too-large";
    if (isUnsaved && now - lastSaveFailureNoticeAt < SAVE_FAILURE_NOTICE_MS) return;
    if (isUnsaved) lastSaveFailureNoticeAt = now;
    showNotice(tr(store.locale(), STORAGE_NOTICES[problem], { title }));
  });

  // 3. Debounced persistence, checkpointed at a fixed pace during long agent turns
  effect(() => {
    if (!store.hydrated()) return;
    store.queued();
    store.startingIds();
    // Subscribe to persisted signals cheaply without constructing full snapshots on every keystroke
    trackPersistedStoreSignals(store);
    const delay = store.isGenerating()
      ? Math.max(SAVE_DEBOUNCE_MS, lastSaveAt + checkpointPause() - Date.now())
      : SAVE_DEBOUNCE_MS;
    const timer = setTimeout(() => void saveNow(), delay);
    cleanup(() => clearTimeout(timer));
  });

  const saveNow = async (): Promise<void> => {
    if (!untracked(() => store.hydrated())) return;
    lastSaveAt = Date.now();
    await savePersistedState(untracked(() => snapshotAppStore(store, hooks.waitingEntries())));
    untracked(() => {
      const waitingIds = hooks.waitingEntries().map((w) => w.sessionId);
      releaseIdleThreads(store, recentIds, waitingIds);
    });
  };

  let recentIds: string[] = [];
  effect(() => {
    const id = store.activeSessionId();
    recentIds = [id, ...recentIds.filter((r) => r !== id)].slice(0, LOADED_THREAD_LIMIT);
  });

  // 3c. While a question is being typed, its CLI starts and opens the session
  const isTypingQuestion = computed(() => {
    const text = store.draft().trim();
    return text !== "" && !text.startsWith("/");
  });
  effect(() => {
    if (!desktop || !store.hydrated() || !store.isCliSelected() || store.isGenerating()) return;
    const session = store.activeSession();
    if (session.messagesLoaded === false || !isTypingQuestion()) return;
    const agent = parseCliBaseUrl(store.cloudConfig().baseUrl);
    if (!agent) return;
    const folder = store.openFolder();
    // If this fails, the turn tries itself and says why
    void prepareCli(agent, folder, cliSessionForNext(session, agent)).catch(() => undefined);
  });

  onThreadsRestored(() => void Promise.resolve().then(saveNow));
  cleanup(() => onThreadsRestored(null));

  // 3b. Streamed text lives outside the thread until the turn ends, so nothing above notices it
  // With a computer paired, isGenerating tells about the computer. Every streamed word changes ownWork.
  const isAnswering = computed(() => store.isGenerating() || store.ownWork().runningIds.length > 0);
  effect(() => {
    if (!isAnswering()) return;
    const id = setInterval(() => {
      // A change to the thread may just have saved it
      if (Date.now() - lastSaveAt >= checkpointPause() - 500) void saveNow();
    }, CHECKPOINT_INTERVAL_MS);
    cleanup(() => clearInterval(id));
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

  // 5. Scheduled tasks
  if (desktop) runScheduler(store, hooks.sendPrompt);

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
    // Only the model settings and a phone show it, and asking starts a process
    // (on Windows a whole PowerShell)
    const whileOpen = detectPlatform() === "windows" ? 30_000 : 5000;
    const id = setInterval(poll, store.drawerOpen() ? whileOpen : 60_000);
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
  /** Every step of a running reply changes its thread, and the phone gets all open threads with it. */
  const REMOTE_SESSIONS_INTERVAL_MS = 2500;
  const sessionsGate = createSessionsGate(REMOTE_SESSIONS_INTERVAL_MS);
  let lastRemotePushAt = 0;
  let remotePushTimer: ReturnType<typeof setTimeout> | null = null;
  let cachedRemoteOpenKey = "";
  let cachedRemoteSessionsRef: ReturnType<AppStore["sessions"]> | null = null;
  let cachedRemoteSessionsSnap: NonNullable<RemoteDesktopSnapshot["sessions"]> = [];
  // Names this run of the desktop, so that a phone never takes a new list for one it already has
  const sessionsRun = Math.random().toString(36).slice(2, 10);
  let sessionsRev = 0;
  let lastSentSessionsRev = -1;
  let remotePushAt = 0;
  /** An earlier wish wins over a later one that is already planned. */
  const pushRemoteSoon = (wait: number) => {
    const at = Date.now() + Math.max(0, wait);
    if (remotePushTimer) {
      if (remotePushAt <= at) return;
      clearTimeout(remotePushTimer);
    }
    remotePushAt = at;
    remotePushTimer = setTimeout(() => {
      remotePushTimer = null;
      lastRemotePushAt = Date.now();
      pushRemoteDesktopState(buildRemoteSnapshot());
    }, Math.max(0, wait));
  };
  const buildRemoteSnapshot = (): RemoteDesktopSnapshot => {
    const rawSessions = store.sessions();
    const runningIds = store.runningIds();
    const askingIds = [...store.approvals(), ...store.questions()].map((ask) => ask.sessionId);
    // A phone shows the text of one reply and one request at a time, first those of what it opened last
    const firstOf = (ids: readonly string[]): string | null =>
      [...store.remoteThreadIds(), store.activeSessionId()].find((id) => ids.includes(id)) ?? ids[0] ?? null;
    const generatingId = firstOf(runningIds);
    const askingId = firstOf(askingIds);
    const pending = store.approvals().find((a) => a.sessionId === askingId);
    const question = store.questions().find((q) => q.sessionId === askingId);
    const messageLimit = relayMessageLimit();
    // Most important first, in case they do not all fit
    const openIds = [...store.remoteThreadIds(), generatingId, ...runningIds, store.activeSessionId()].filter(
      (id): id is string => Boolean(id),
    );
    const openWorks = store.remoteOpenWorks();
    const openKey = JSON.stringify([openIds, openWorks, messageLimit]);
    if (rawSessions !== cachedRemoteSessionsRef || openKey !== cachedRemoteOpenKey) {
      cachedRemoteOpenKey = openKey;
      cachedRemoteSessionsRef = rawSessions;
      sessionsRev += 1;
      cachedRemoteSessionsSnap = toRemoteSessions(rawSessions, openIds, openWorks, messageLimit);
    }
    // Build live list of downloaded Local GGUFs + authorized CLI / Cloud models on Desktop
    const availableModels: RemoteAvailableModel[] = [];
    const curTarget = store.routeTarget();
    const curRunId = store.runningModelId();
    const cached = store.cachedModels();
    for (const m of store.allModels()) {
      if ((!cached[m.id] && curRunId !== m.id) || !mayPhoneChoose(store, null)) continue;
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
    const cli = store.cliPermission();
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
      // The phone could not choose it either, see `select_model`
      if (!mayPhoneChoose(store, parseCliBaseUrl(prov.baseUrl))) continue;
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
      const inUse =
        curTarget === "cloud" && curCloud.baseUrl === (urls[prov.id]?.trim() || prov.baseUrl);
      const quick = quickProviderModels(prov, fetchedModels[prov.id], inUse ? curCloud.model : undefined);
      const older = (fetchedModels[prov.id] ?? []).filter(
        (m) => isOlderCliModel(prov.id, m) && !quick.includes(m),
      );
      for (const modelName of [...quick, ...older]) {
        availableModels.push({
          id: `cloud:${prov.id}:${modelName}`,
          label: providerModelName(prov.id, modelName),
          provider: prov.label,
          kind: isCli ? "cli" : "cloud",
          active: inUse && curCloud.model === modelName,
          older: older.includes(modelName) || undefined,
        });
      }
    }

    const usage = getDailyUsageSummary(nowMs);
    // What the person waits for is shown at once: another thread, a question, what came of a request, the end of the reply
    const sessionsFor = JSON.stringify([openKey, pending?.id, question?.id, store.phoneReports().at(-1)?.id]);
    const isNew = sessionsRev !== lastSentSessionsRev;
    const wait = isNew ? sessionsGate(sessionsFor, store.isGenerating() && lastSentSessionsRev >= 0, nowMs) : 0;
    const includeSessions = isNew && wait === 0;
    if (includeSessions) lastSentSessionsRev = sessionsRev;
    else if (isNew) pushRemoteSoon(wait);
    const snapshot: RemoteDesktopSnapshot = {
      sessionsRev: `${sessionsRun}-${lastSentSessionsRev}`,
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
      folders: phoneFolders(store),
      ...(store.isTerminalListWanted() ? { terminalSessions: store.terminalSessions() } : {}),
      reports: store.phoneReports(),
      workActions: Object.fromEntries(
        openWorks.flatMap(({ messageId }) => {
          const actions = store.workActions()[messageId];
          return actions ? [[messageId, actions]] : [];
        }),
      ),
      permissionMode: store.permissionMode(),
      permissionLocked: isReadonlyLocked(store) || undefined,
      cliPermission: cli ? { name: cli.name, mode: cli.picked ?? cli.own } : undefined,
      webSearchEnabled: store.webSearchEnabled(),
      enableThinking: store.enableThinking(),
      engineRssMb: store.engineRssMb(),
      contextOccupancyLabel: store.contextOccupancyLabel(),
      isGenerating: store.isGenerating(),
      generatingSessionId: generatingId,
      runningIds: [...runningIds],
      waitingIds: [...new Set(askingIds)],
      activeSessionId: store.activeSessionId(),
      streamingOverlay: (generatingId && store.overlays()[generatingId]) || null,
      pendingApproval: pending
        ? {
            id: pending.id,
            sessionId: pending.sessionId,
            toolName: pending.req.toolName,
            summary: pending.req.summary,
            detail: pending.req.detail,
            riskLevel: pending.req.riskLevel,
            riskReason: pending.req.riskReason,
          }
        : null,
      pendingQuestion: question
        ? { id: question.id, sessionId: question.sessionId, question: question.question, options: question.options }
        : null,
      queued: store.queued().map((q) => ({ ...q, text: q.text.slice(0, 4000) })),
      ...(includeSessions ? { sessions: cachedRemoteSessionsSnap } : {}),
    };
    return fitSnapshot(snapshot, messageLimit);
  };
  // Every signal the snapshot reads. The effect only watches them; the snapshot itself is built when it is sent.
  const remoteSnapshotSources: Array<() => unknown> = [
    relayMessageLimit,
    store.approvals,
    store.questions,
    store.runningIds,
    store.queued,
    store.sessions,
    store.remoteThreadIds,
    store.remoteOpenWorks,
    store.workActions,
    store.phoneReports,
    store.isTerminalListWanted,
    store.terminalSessions,
    store.activeSessionId,
    store.overlays,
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
    cliModelInfo,
    providerHealthVersion,
    store.workspaceDir,
    store.permissionMode,
    store.isReadonlyFromPhone,
    store.cliPermission,
    store.cliModes,
    cliOwnModes,
    store.webSearchEnabled,
    store.enableThinking,
    store.engineRssMb,
    store.contextOccupancyLabel,
  ];
  effect(() => {
    if (store.remoteOpenWorks().length === 0) return;
    const timer = setTimeout(() => store.remoteOpenWorks.set([]), OPEN_WORK_MS);
    cleanup(() => clearTimeout(timer));
  });
  // The phone keeps the list it got
  effect(() => {
    if (!desktop || !store.isTerminalListWanted() || store.terminalSessions().state === "loading") return;
    const timer = setTimeout(() => store.isTerminalListWanted.set(false), OPEN_WORK_MS);
    cleanup(() => clearTimeout(timer));
  });
  // A thread that ran stays in full, so a phone can quote its result when it ends
  effect(() => {
    const running = store.runningIds();
    if (!desktop || running.length === 0) return;
    store.remoteThreadIds.update((ids) => withRunningThreads(ids, running));
  });
  effect(() => {
    if (!desktop || !store.gatewayRunning() || !store.phoneAccess() || store.pairingUnreadable()) {
      if (remotePushTimer) clearTimeout(remotePushTimer);
      remotePushTimer = null;
      lastSentSessionsRev = -1;
      return;
    }
    for (const read of remoteSnapshotSources) read();
    pushRemoteSoon(REMOTE_PUSH_INTERVAL_MS - (Date.now() - lastRemotePushAt));
  });

  effect(() => {
    const enabled = store.phoneScreenControl();
    if (desktop && store.gatewayRunning()) pushScreenAccess(enabled);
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

  effect(() => setRemoteLocale(store.locale()));
  /** Tests the link to the paired desktop now rather than at its next turn. */
  let checkRemoteLink: (() => void) | null = null;
  effect(() => {
    if (lifecycle() === "active") checkRemoteLink?.();
  });

  // 10. Mobile Companion -> Desktop live sync (WebSocket Hibernation for relay, HTTP poll for LAN)
  let wasPaired = false;
  /** The desktop's open request and its entry in the notification list. */
  let listedAsk: { askId: string; entryId: string } | null = null;
  const settleListedAsk = () => {
    if (listedAsk) markNotificationRead(listedAsk.entryId);
    listedAsk = null;
  };
  effect(() => {
    store.remoteRetryNonce();
    const cfg = store.remoteDesktop();
    if (desktop || !cfg) {
      if (wasPaired) {
        // What the desktop was doing would otherwise look like this phone's own running reply
        batch(() => {
          showOwnWork(store);
          store.approvals.set([]);
          store.questions.set([]);
          store.remoteWaitingIds.set([]);
        });
        settleListedAsk();
        wasPaired = false;
      }
      store.remoteConnected.set(false);
      store.remoteHostCapabilities.set(null);
      store.remoteLastError.set("");
      return;
    }
    store.remoteLastError.set("");
    // The computer's questions take the screen, so this phone's own reply goes on without an answer
    if (!wasPaired) untracked(() => hooks.cancelPendingPrompts?.());
    wasPaired = true;

    let lastAppliedSessionsRev = "";
    let shortestWay = Infinity;
    let answeredApprovalId = "";
    let answeredQuestionId = "";
    const reportError = (err: unknown) => showNotice(err instanceof Error ? err.message : String(err), true);
    const withShortenedNote = (text: string) =>
      [text, tr(store.locale(), "remote.shortened")].filter(Boolean).join("\n\n");
    const applySnapshot = (st: RemoteDesktopSnapshot | null) => {
      if (!st) return;
      if (st.sentAt !== undefined) {
        // A state kept by the relay arrives late; the one with the shortest way tells the clocks apart
        shortestWay = Math.min(shortestWay, Date.now() - st.sentAt);
        store.remoteClockGap.set(clockGapOf(shortestWay));
      }
      const shownId = st.isGenerating ? (st.generatingSessionId ?? st.activeSessionId) : null;
      // Versions before 0.1.6 answer one thread at a time
      const runningIds = st.runningIds ?? (shownId ? [shownId] : []);
      const finishedIds = store.runningIds().filter((id) => !runningIds.includes(id));
      const curQuestion = store.questions()[0];
      const question = st.pendingQuestion?.id === answeredQuestionId ? null : st.pendingQuestion;
      const isNewQuestion = Boolean(question) && curQuestion?.id !== question?.id;
      const curPending = store.approvals()[0];
      // A snapshot taken before the desktop received our answer still lists the answered request
      const incoming = st.pendingApproval?.id === answeredApprovalId ? null : st.pendingApproval;
      const samePending = Boolean(incoming) && curPending?.id === incoming?.id;
      batch(() => {
        store.runningIds.set(runningIds);
        store.remoteWaitingIds.set(st.waitingIds ?? []);
        const incomingQueued = st.queued ?? [];
        const pendingLocalQueued = store
          .queued()
          .filter(
            (q) =>
              q.id.startsWith("opt-q-") &&
              !incomingQueued.some((dq) => dq.sessionId === q.sessionId && dq.text === q.text),
          );
        store.queued.set([...incomingQueued, ...pendingLocalQueued]);
        // Of the other replies the text stays as it was last seen
        const overlays = Object.entries(store.overlays()).filter(([id]) => id !== shownId && runningIds.includes(id));
        store.overlays.set(
          Object.fromEntries(shownId && st.streamingOverlay ? [...overlays, [shownId, st.streamingOverlay]] : overlays),
        );
        if (st.modelName) store.remoteModelName.set(st.modelName);
        if (typeof st.autoRoute === "boolean") store.remoteAutoRoute.set(st.autoRoute);
        if (Array.isArray(st.availableModels)) {
          store.remoteAvailableModels.set(st.availableModels);
        }
        store.remoteWorkspaceDir.set(st.workspaceDir || "");
        store.remoteFolders.set(Array.isArray(st.folders) ? st.folders : null);
        if (st.terminalSessions) store.terminalSessions.set(st.terminalSessions);
        if (st.workActions) store.workActions.update((all) => ({ ...all, ...st.workActions }));
        if (
          st.permissionMode === "readonly" ||
          st.permissionMode === "ask" ||
          st.permissionMode === "auto"
        ) {
          store.remotePermissionMode.set(st.permissionMode);
        }
        store.remotePermissionLocked.set(st.permissionLocked === true);
        store.remoteCliPermission.set(st.cliPermission ?? null);
        if (typeof st.webSearchEnabled === "boolean") {
          store.remoteWebSearchEnabled.set(st.webSearchEnabled);
        }
        if (typeof st.enableThinking === "boolean") {
          store.remoteEnableThinking.set(st.enableThinking);
        }
        if (st.hostCapabilities) {
          store.remoteHostCapabilities.set(st.hostCapabilities);
        }
        if (Array.isArray(st.sessions) && st.sessions.length > 0 && st.sessionsRev !== lastAppliedSessionsRev) {
          lastAppliedSessionsRev = st.sessionsRev;
          store.remotePlaces.update((all) => ({
            ...all,
            ...Object.fromEntries(
              st.sessions?.map((s) => [
                s.id,
                { folder: s.workspaceDir ?? "", copy: s.workCopy ?? null, chosen: all[s.id]?.chosen },
              ]) ?? [],
            ),
          }));
          confirmShownPrompts(
            cfg.e2eeKey,
            st.sessions.flatMap((s) =>
              s.messages
                .filter((m) => m.role === "user")
                .map((m) => ({ id: m.id, sessionId: s.id, text: m.content })),
            ),
          );
          mirrorRemoteSessions(
            store,
            st.sessions.map((s) => ({
              id: s.id,
              title: s.title,
              updatedAt: s.updatedAt,
              messages: s.messages.map((m) => ({
                id: m.id,
                role: m.role,
                content: m.shortened ? withShortenedNote(m.content) : m.content,
                images: m.images,
                reasoning: m.reasoning,
                modelName: m.modelName,
                sources: m.sources,
                metrics: m.metrics
                  ? {
                      predTps: m.metrics.predTps,
                      wallMs: m.metrics.wallMs ?? 0,
                      turnMs: m.metrics.turnMs,
                    }
                  : undefined,
                startedAt: m.startedAt,
                toolCalls: m.toolCalls,
                supplements: m.supplements,
                deliverables: m.deliverables,
                artifacts: m.artifacts?.map((a) => ({ ...a, content: "" })),
                work: m.work,
                error: m.error,
                interrupted: m.interrupted,
                filesElsewhere: m.filesElsewhere,
                truncated: m.truncated,
              })),
              messagesLoaded: s.loaded !== false,
              loadError: s.loadFailed,
              failed: s.failed,
            })),
            st.activeSessionId,
            Object.fromEntries(
              st.sessions.map((s) => [s.id, { omitted: s.omitted ?? 0, isPartial: s.partial === true }]),
            ),
          );
        }
        if (incoming && !samePending) {
          const card: PendingApprovalState = {
            id: incoming.id,
            sessionId: incoming.sessionId ?? shownId ?? st.activeSessionId,
            req: incoming.shortened ? { ...incoming, detail: withShortenedNote(incoming.detail) } : incoming,
            resolve: (outcome) => {
              store.approvals.set([]);
              answeredApprovalId = incoming.id;
              void sendRemoteApproval(cfg, incoming.id, outcome.decision, outcome.feedback).catch((err) => {
                answeredApprovalId = "";
                if (store.approvals().length === 0 && store.remoteDesktop()?.url === cfg.url) {
                  store.approvals.set([card]);
                }
                reportError(err);
              });
            },
          };
          store.approvals.set([card]);
        } else if (!incoming && curPending) {
          store.approvals.set([]);
        }
        if (question && isNewQuestion) {
          const card: PendingAskUserState = {
            ...question,
            sessionId: question.sessionId ?? shownId ?? st.activeSessionId,
            resolve: (answer) => {
              store.questions.set([]);
              answeredQuestionId = question.id;
              void sendRemoteAnswer(cfg, question.id, answer).catch((err) => {
                answeredQuestionId = "";
                if (store.questions().length === 0 && store.remoteDesktop()?.url === cfg.url) {
                  store.questions.set([card]);
                }
                reportError(err);
              });
            },
          };
          store.questions.set([card]);
        } else if (!question && curQuestion) {
          store.questions.set([]);
        }
      });
      if (st.sessionsRev) {
        const run = st.sessionsRev.slice(0, st.sessionsRev.lastIndexOf("-"));
        if (computerRun && run !== computerRun) store.awaitedReports.set([]);
        computerRun = run;
      }
      for (const { id, about, text, isFailure } of st.reports ?? []) {
        if (seenReports.has(id)) continue;
        seenReports.add(id);
        // Others are the answers to other phones
        if (!store.awaitedReports().includes(about)) continue;
        store.awaitedReports.update((all) => all.filter((a) => a !== about));
        if (text) showNotice(text, isFailure);
      }
      const nameOf = (id: string) => titleOf(store.sessions().find((s) => s.id === id), store.t());
      for (const finishedId of finishedIds) {
        const last = lastReply(store.sessions().find((s) => s.id === finishedId));
        if (last?.role === "assistant" && !last.interrupted) {
          notifyUser(store, {
            kind: "done",
            title: tr(store.locale(), last.error ? "notifications.failed" : "notifications.done", {
              title: nameOf(finishedId),
            }),
            body: last.error || last.content,
            sessionId: finishedId,
            failed: Boolean(last.error),
            onScreen: hooks.isShowingThread(finishedId),
          });
        }
      }
      const ask = incoming ?? question;
      if (ask?.id === listedAsk?.askId) return;
      settleListedAsk();
      if (!ask) return;
      const askedId = ask.sessionId ?? shownId ?? st.activeSessionId;
      const entry = notifyUser(store, {
        kind: incoming ? "approval" : "question",
        title: tr(store.locale(), "notifications.waiting", { title: nameOf(askedId) }),
        body: incoming ? approvalQuestion(incoming, store.locale()) : (question?.question ?? ""),
        sessionId: askedId,
        onScreen: hooks.isShowingThread(askedId),
      });
      listedAsk = { askId: ask.id, entryId: entry.id };
    };

    if (isRelayRoomUrl(cfg.url) && typeof WebSocket !== "undefined") {
      const connection = connectRemoteDesktopWs(cfg, {
        onProblem: (p) => store.remoteLastError.set(p ? remoteProblemText(store.locale(), p) : ""),
        onStatus: (online, st) => {
          store.remoteConnected.set(online);
          applySnapshot(st);
        },
        onConnectionChange: (connected) => {
          // Connected to the relay says nothing about the desktop: its status follows
          if (connected) return;
          store.remoteConnected.set(false);
          store.remoteRttMs.set(null);
        },
        onRoundTrip: (ms) => store.remoteRttMs.set(ms),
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
      checkRemoteLink = connection.check;
      cleanup(() => {
        checkRemoteLink = null;
        connection.close();
      });
      return;
    }

    let cancelled = false;
    let stateVersion = "";
    let held: HeldRemoteState = {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (cancelled) return;
      timer = null;
      // Pause LAN polling while backgrounded on mobile to save battery
      if (untracked(() => lifecycle()) !== "active") {
        timer = setTimeout(() => void poll(), 3000);
        return;
      }
      let nextDelay = 1200;
      try {
        if (untracked(() => store.remoteStateStale())) {
          stateVersion = "";
          held = {};
          store.remoteStateStale.set(false);
        }
        const res = await fetchRemoteDesktopStatus(cfg, stateVersion, held);
        if (cancelled) return;
        if (res.state) stateVersion = res.version ?? "";
        store.remoteConnected.set(true);
        store.remoteLastError.set("");
        if (res.rttMs) store.remoteRttMs.set(res.rttMs);
        if (res.capabilities) store.remoteHostCapabilities.set(res.capabilities);
        applySnapshot(res.state);
        if (store.isGenerating()) nextDelay = 350;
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
    checkRemoteLink = () => {
      // Without a timer a request is under way already
      if (!timer) return;
      clearTimeout(timer);
      void poll();
    };
    cleanup(() => {
      checkRemoteLink = null;
      cancelled = true;
      if (timer) clearTimeout(timer);
    });
  });

  const earlyPairLinks: string[] = [];
  effect(() => {
    if (!store.hydrated()) return;
    for (const url of earlyPairLinks.splice(0)) hooks.onPairDeepLink?.(url);
  });

  // 11. Mobile `stoa://pair?...` deep-link handler (1-tap pairing from WeChat / Notes / Safari)
  effect(() => {
    if (desktop || !hooks.onPairDeepLink) return;
    let unsub: (() => void) | undefined;
    try {
      unsub = UrlScheme.on("open", (e) => {
        if (parseStoaUrl(e.url).action !== "pair") return;
        // The link that starts the app comes before the paired computers are loaded
        if (untracked(() => store.hydrated())) hooks.onPairDeepLink?.(e.url);
        else earlyPairLinks.push(e.url);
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
  const kvSlots = new SessionKvSlotManager(3, {
    save: saveKvSlot,
    restore: restoreKvSlot,
    remove: (filename) => fs.unlink(`${process.dataDir}/kv-slots/${filename}`),
  });
  if (desktop) onThreadDeleted((id) => void kvSlots.forget(id));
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

  return { saveNow };
}
