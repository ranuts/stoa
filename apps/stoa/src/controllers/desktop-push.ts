import { cleanup, computed, effect } from "nsh";
import { cliDetectionDone, cliModelInfo, cliOwnModes, isOlderCliModel, parseCliBaseUrl, providerModelName, quickProviderModels, readyCliProviderIds } from "../cli-backend";
import { relayMessageLimit, type RemoteAvailableModel, type RemoteDesktopSnapshot, type RemoteProviderHealth } from "../gateway";
import { backupsRevision } from "../harness/hitl";
import { CLOUD_PROVIDERS } from "../inference/cloud-presets";
import { getDailyUsageSummary, getProviderHealth, providerHealthVersion } from "../inference/provider-pool";
import { createSessionsGate, fitSnapshot, OPEN_WORK_MS, type OpenWork, toRemoteSessions, withRunningThreads } from "../remote-sessions";
import type { AppStore } from "../store/useAppStore";
import { isReadonlyLocked, mayPhoneChoose, phoneFolders } from "./phone-limits";

const REMOTE_PUSH_INTERVAL_MS = 180;
/** Every step of a running reply changes its thread. */
const REMOTE_SESSIONS_INTERVAL_MS = 2500;

/** The downloaded models and those of the CLIs and services that are set up, with how these do. */
function sentModels(store: AppStore, nowMs: number) {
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
  return { availableModels, providerHealth };
}

/** On the computer: tells the gateway, and through it the paired phones, what is going on. */
export function registerDesktopPush(opts: { store: AppStore; send: (snapshot: RemoteDesktopSnapshot) => void }): void {
  const { store, send } = opts;
  const sessionsGate = createSessionsGate(REMOTE_SESSIONS_INTERVAL_MS);
  let lastRemotePushAt = 0;
  let remotePushTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() =>
    cleanup(() => {
      if (remotePushTimer) {
        clearTimeout(remotePushTimer);
        remotePushTimer = null;
      }
    }),
  );
  let cachedRemoteOpenKey = "";
  let cachedMessageLimit = 0;
  let cachedBackups = -1;
  /** The replies whose work was asked for last. That it is no longer sent is nothing new to a phone. */
  let askedWorks: OpenWork[] = [];
  /** How often the threads changed because of such a request, which a phone waits for. */
  let answered = 0;
  let cachedRemoteSessionsRef: ReturnType<AppStore["sessions"]> | null = null;
  let cachedRemoteSessionsSnap: NonNullable<RemoteDesktopSnapshot["sessions"]> = [];
  let cachedRemoteSessionsJson = "[]";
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
      send(buildRemoteSnapshot());
    }, Math.max(0, wait));
  };
  const cachedModelsSnap = computed(() => {
    // Re-evaluate only when model catalogs, keys, route, CLI status, or provider health change (not every 180ms token tick)
    providerHealthVersion();
    return sentModels(store, Date.now());
  });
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
    const isAskedAgain = openWorks.length > 0 && openWorks !== askedWorks;
    if (isAskedAgain) askedWorks = openWorks;
    const openKey = JSON.stringify([openIds, askedWorks, messageLimit]);
    // The diff of a rewritten file is made with its backup
    const backups = backupsRevision();
    const isStale = rawSessions !== cachedRemoteSessionsRef || openKey !== cachedRemoteOpenKey || backups !== cachedBackups;
    if (isStale || isAskedAgain) {
      const sessions = toRemoteSessions(rawSessions, openIds, openWorks, messageLimit);
      const sessionsJson = JSON.stringify(sessions);
      // With another limit the last ones may not have arrived
      if (messageLimit !== cachedMessageLimit || sessionsJson !== cachedRemoteSessionsJson) {
        sessionsRev += 1;
        if (isAskedAgain) answered += 1;
        cachedRemoteSessionsSnap = sessions;
        cachedRemoteSessionsJson = sessionsJson;
      }
      cachedRemoteOpenKey = openKey;
      cachedBackups = backups;
      cachedMessageLimit = messageLimit;
      cachedRemoteSessionsRef = rawSessions;
    }
    const nowMs = Date.now();
    const cli = store.cliPermission();
    const { availableModels, providerHealth } = cachedModelsSnap();
    const usage = getDailyUsageSummary(nowMs);
    // What the person waits for is shown at once: another thread, a question, what came of a request, the end of the reply
    const sessionsFor = JSON.stringify([openKey, answered, pending?.id, question?.id, store.phoneReports().at(-1)?.id]);
    const isNew = sessionsRev !== lastSentSessionsRev;
    const wait = isNew ? sessionsGate(sessionsFor, store.isGenerating() && lastSentSessionsRev >= 0, nowMs) : 0;
    const includeSessions = isNew && wait === 0;
    if (includeSessions) lastSentSessionsRev = sessionsRev;
    else if (isNew) pushRemoteSoon(wait);
    const snapshot: RemoteDesktopSnapshot = {
      sessionsRev: `${sessionsRun}-${lastSentSessionsRev}`,
      modelName: store.currentModelDisplay(),
      autoRoute: store.autoRoute(),
      routeTarget: store.routeTarget(),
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
        [...openWorks, ...store.remoteAskedActions()].flatMap(({ messageId }) => {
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
      hiddenThreads: rawSessions.length - cachedRemoteSessionsSnap.length,
      ...(includeSessions ? { sessions: cachedRemoteSessionsSnap } : {}),
    };
    return fitSnapshot(snapshot, messageLimit);
  };
  // Every signal the snapshot reads. The effect only watches them; the snapshot itself is built when it is sent.
  const remoteSnapshotSources: Array<() => unknown> = [
    relayMessageLimit,
    backupsRevision,
    store.approvals,
    store.questions,
    store.runningIds,
    store.queued,
    store.sessions,
    store.remoteThreadIds,
    store.remoteOpenWorks,
    store.remoteAskedActions,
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
    store.workspaceDir,
    store.permissionMode,
    store.isReadonlyFromPhone,
    store.cliPermission,
    store.cliModes,
    cliOwnModes,
    store.webSearchEnabled,
    store.enableThinking,
  ];
  for (const asked of [store.remoteOpenWorks, store.remoteAskedActions]) {
    effect(() => {
      if (asked().length === 0) return;
      const timer = setTimeout(() => asked.set([]), OPEN_WORK_MS);
      cleanup(() => clearTimeout(timer));
    });
  }
  // The phone keeps the list it got
  effect(() => {
    if (!store.isTerminalListWanted() || store.terminalSessions().state === "loading") return;
    const timer = setTimeout(() => store.isTerminalListWanted.set(false), OPEN_WORK_MS);
    cleanup(() => clearTimeout(timer));
  });
  // A thread that ran stays in full, so a phone can quote its result when it ends
  effect(() => {
    const running = store.runningIds();
    if (running.length === 0) return;
    store.remoteThreadIds.update((ids) => withRunningThreads(ids, running));
  });
  effect(() => {
    if (!store.gatewayRunning() || !store.phoneAccess() || store.pairingUnreadable()) {
      if (remotePushTimer) clearTimeout(remotePushTimer);
      remotePushTimer = null;
      lastSentSessionsRev = -1;
      return;
    }
    for (const read of remoteSnapshotSources) read();
    pushRemoteSoon(REMOTE_PUSH_INTERVAL_MS - (Date.now() - lastRemotePushAt));
  });
}
