import type { ShowNotice } from "../notice-duration";
import * as fs from "fs/promises";
import { batch, cleanup, computed, effect, lifecycle, Storage, untracked, UrlScheme } from "nsh";
import { cliSessionForNext, parseCliBaseUrl, prepareCli } from "../cli-backend";
import { registerCliStatus } from "../store/cli-status";
import { createCloudKeys } from "../store/cloud-keys";
import { configureDeclinedParamStore, restoreKvSlot, saveKvSlot } from "../inference/client";
import { getEngineRssMb } from "../inference/engine";
import { detectHardwareProfile } from "../inference/fit";
import { pushGatewayRouterConfig, pushRemoteDesktopState, pushScreenAccess } from "../gateway";
import { loadGoogleGmailSession } from "../gmail";
import { type I18nKey, tr } from "../i18n";
import { SessionKvSlotManager } from "../inference/kv-cache";
import { buildCompliantFailoverCandidates, providerHealthVersion } from "../inference/provider-pool";
import {
  loadSavedCustomRelayUrl,
  loadSavedRemoteDevices,
  requestRemoteSession,
  setRemoteLocale,
} from "../remote-client";
import { loadPushAddressSecure, loadSearchApiKeySecure } from "../keychain";
import { pushAddress } from "../push";
import { connectChromeMcp, disconnectChromeMcp, isChromeMcpConnected } from "../mcp-stdio";
import process from "process";
import type { ModelSpec } from "../inference/models";
import type { Session } from "../types";
import { detectPlatform } from "../platform";
import { registerDesktopPush } from "./desktop-push";
import { registerPhoneSync } from "./phone-sync";
import { runScheduler } from "./scheduler";
import type { CustomSkill } from "../commands";
import { loadBundledSkills, loadUserDiskSkills } from "../skills-loader";
import {
  isStorageBlocked,
  hydrateSessionMessages,
  loadPersistedState,
  onStorageProblem,
  onThreadDeleted,
  onThreadsRestored,
  saveDraftsOnly,
  savePersistedState,
  type StorageProblem,
  LOADED_THREAD_LIMIT,
} from "../storage";
import {
  hydrateAppStore,
  snapshotAppStore,
  snapshotDrafts,
  trackPersistedStoreSignals,
  type AppStore,
  type WaitingPrompt,
  releaseIdleThreads,
} from "../store/useAppStore";
import { cleanupOldSpillFiles } from "../harness/tools/sandbox";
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
  /** Clears retained write-command requestId once the desktop confirms or settles it. */
  onReportSettled?: (about: string) => void;
  /** What was sent while the app was starting can go out now. */
  onLaunched?: () => void;
  onPairDeepLink?: (rawUrl: string) => void;
  onAskDeepLink?: (prompt: string) => void;
  onNewDeepLink?: () => void;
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
      // Start local engine health & cached model scan immediately in parallel with keychain reads
      const desktopEarlyScans = desktop
        ? Promise.all([hooks.refreshHealth(), hooks.refreshModelsAndGgufs()])
        : null;
      desktopEarlyScans?.catch(() => undefined);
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
      const mergeSkills = (diskSkills: CustomSkill[]) => {
        if (disposed) return;
        const bundledSkills = loadBundledSkills();
        const bundledCmds = new Set(bundledSkills.map((s) => s.command.toLowerCase()));
        store.customSkills.update((prev) => {
          const base = prev.filter(
            (s) =>
              !s.id.startsWith("skill-user-") &&
              !s.id.startsWith("skill-builtin-") &&
              !(s.id === "skill-review" && bundledCmds.has(s.command.toLowerCase())),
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
      };

      if (desktop) {
        // A service that is offline or still downloads takes up to a minute; nothing below needs one
        void hooks.loadMcpRegistry().catch(() => undefined);
        await Promise.all([
          desktopEarlyScans ?? Promise.all([hooks.refreshHealth(), hooks.refreshModelsAndGgufs()]),
          loadUserDiskSkills()
            .then((diskSkills) => mergeSkills(diskSkills))
            .catch(() => mergeSkills([])),
        ]);
      } else {
        // Mobile standalone mode also receives all bundled SKILL.md slash commands
        mergeSkills([]);
      }

      if (disposed) return;
      // Only now the saved keys, the downloaded models and a running engine are known
      if (persisted === null && !isStorageBlocked()) store.isFirstUse.set(true);
      if (desktop && store.chromeMcpAutoConnect() && !isChromeMcpConnected()) {
        void connectChromeMcp(() => store.chromeMcpConn.set(null))
          .then((conn) => {
            if (!disposed) store.chromeMcpConn.set(conn);
            else disconnectChromeMcp();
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
        if (untracked(store.remoteConnected) && untracked(store.activeSessionId) === targetId) {
          store.sessions.update((list) =>
            list.map((s) =>
              s.id === targetId && s.messagesLoaded === false ? { ...s, loadError: true } : s,
            ),
          );
        }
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
  cleanup(() => onStorageProblem(null));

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

  // 3b. Lightweight debounced draft persistence — tracks all threads so background updates flush
  effect(() => {
    if (!store.hydrated()) return;
    store.draft.all();
    const timer = setTimeout(() => {
      if (!untracked(() => store.hydrated())) return;
      const drafts = untracked(() => snapshotDrafts(store));
      void saveDraftsOnly(drafts).then((ok) => {
        if (!ok) void saveNow();
      });
    }, SAVE_DEBOUNCE_MS);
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

  // 4. Scheduled tasks (dead 360ms progressStep timer removed — progressDots is unused)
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
      if (
        !unloadInFlight &&
        !hooks.mainWindowOpen() &&
        store.runningModelId() &&
        !store.busyModelId() &&
        !store.isGenerating() &&
        store.startingIds().length === 0
      ) {
        unloadInFlight = true;
        const unloadedId = store.runningModelId();
        void saveKvSlot(store.baseUrl(), `stoa-${unloadedId}.bin`)
          .catch(() => undefined)
          .finally(() => {
            unloadInFlight = false;
            if (
              !hooks.mainWindowOpen() &&
              !store.busyModelId() &&
              !store.isGenerating() &&
              store.startingIds().length === 0 &&
              store.runningModelId() === unloadedId
            ) {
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
        !store.busyModelId() &&
        !store.isGenerating() &&
        store.startingIds().length === 0 &&
        Date.now() - hooks.getLastActivityAt() >= mins * 60_000
      ) {
        unloadInFlight = true;
        void (async () => {
          const unloadedId = store.runningModelId();
          try {
            await saveKvSlot(store.baseUrl(), `stoa-${unloadedId}.bin`).catch(() => undefined);
            if (
              !store.busyModelId() &&
              !store.isGenerating() &&
              store.startingIds().length === 0 &&
              store.runningModelId() === unloadedId &&
              Date.now() - hooks.getLastActivityAt() >= mins * 60_000
            ) {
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

  if (desktop) registerDesktopPush({ store, send: pushRemoteDesktopState });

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
  if (!desktop) registerPhoneSync(hooks);

  const earlyDeepLinks: string[] = [];
  const dispatchMobileDeepLink = (url: string) => {
    const parsed = parseStoaUrl(url);
    if (parsed.action === "pair") {
      hooks.onPairDeepLink?.(url);
    } else if (parsed.action === "ask" && parsed.query) {
      hooks.onAskDeepLink?.(parsed.query);
    } else if (parsed.action === "new") {
      hooks.onNewDeepLink?.();
    }
  };
  effect(() => {
    if (!store.hydrated()) return;
    for (const url of earlyDeepLinks.splice(0)) dispatchMobileDeepLink(url);
  });

  // 11. Mobile `stoa://pair|ask|new` deep-link handler
  effect(() => {
    if (desktop) return;
    let unsub: (() => void) | undefined;
    try {
      unsub = UrlScheme.on("open", (e) => {
        const action = parseStoaUrl(e.url).action;
        if (action !== "pair" && action !== "ask" && action !== "new") return;
        // The link that starts the app comes before threads & paired computers are loaded
        if (untracked(() => store.hydrated())) dispatchMobileDeepLink(e.url);
        else earlyDeepLinks.push(e.url);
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
  if (desktop) {
    onThreadDeleted((id) => void kvSlots.forget(id));
    cleanup(() => onThreadDeleted(null));
  }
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
