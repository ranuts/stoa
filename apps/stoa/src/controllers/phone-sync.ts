import { batch, cleanup, effect, lifecycle, untracked } from "nsh";
import { isNewerStateVersion, recordEpochTransition } from "@stoa/core/protocol";
import { approvalQuestion } from "../components/task/approval-text";
import type { RemoteDesktopSnapshot } from "../gateway";
import type { PendingApprovalState, PendingAskUserState } from "../harness/approvals";
import { tr } from "../i18n";
import { markNotificationRead, notifyUser } from "../notifications";
import {
  confirmShownPrompts,
  connectRemoteDesktopWs,
  fetchRemoteDesktopStatus,
  formatDisplayRemoteHost,
  type HeldRemoteState,
  isRelayRoomUrl,
  RemoteHttpError,
  sendRemoteAnswer,
  sendRemoteApproval,
} from "../remote-client";
import { clockGapOf } from "../remote-sessions";
import { mirrorRemoteSessions, showOwnWork, titleOf } from "../store/useAppStore";
import { lastReply } from "../task-state";
import type { AppLifecycleHooks } from "./lifecycle-controller";
import { remoteProblemText } from "./remote-bridge";

/** On a phone: follows the paired computer, through the relay's socket or by asking it on the same Wi-Fi. */
export function registerPhoneSync(
  hooks: Pick<AppLifecycleHooks, "store" | "showNotice" | "isShowingThread" | "cancelPendingPrompts"> & {
    onReportSettled?: (about: string) => void;
  },
): void {
  const { store, showNotice } = hooks;
  /** Kept over a lost connection, during which a report may have come. */
  const seenReports = new Set<string>();
  /** The computer's app since its last start, which knows nothing of requests made before. */
  let computerRun = "";
  /** What was running before a state came that the relay had kept. Kept over a new connection to the same computer. */
  let runningBefore: readonly string[] | null = null;
  let followedUrl = "";
  /** Tests the link to the paired desktop now rather than at its next turn. */
  let checkRemoteLink: ((awayMs?: number) => void) | null = null;
  let pauseRemoteLink: (() => void) | null = null;
  let backgroundedAt = 0;
  effect(() => {
    if (lifecycle() === "active") {
      const awayMs = backgroundedAt > 0 ? Date.now() - backgroundedAt : 0;
      backgroundedAt = 0;
      checkRemoteLink?.(awayMs);
    } else {
      if (backgroundedAt === 0) backgroundedAt = Date.now();
      pauseRemoteLink?.();
    }
  });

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
    if (cfg?.url !== followedUrl) runningBefore = null;
    followedUrl = cfg?.url ?? "";
    if (!cfg) {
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
    let latestApprovalId: string | null = null;
    let latestQuestionId: string | null = null;
    let disposed = false;
    const reportError = (err: unknown) => showNotice(err instanceof Error ? err.message : String(err), true);
    const withShortenedNote = (text: string) =>
      [text, tr(store.locale(), "remote.shortened")].filter(Boolean).join("\n\n");
    const applySnapshot = (st: RemoteDesktopSnapshot | null, isKept = false) => {
      if (!st) return;
      if (st.sentAt !== undefined) {
        // A state kept by the relay arrives late; the one with the shortest way tells the clocks apart
        shortestWay = Math.min(shortestWay, Date.now() - st.sentAt);
        store.remoteClockGap.set(clockGapOf(shortestWay));
      }
      const shownId = st.isGenerating ? (st.generatingSessionId ?? st.activeSessionId) : null;
      // Versions before 0.1.6 answer one thread at a time
      const runningIds = st.runningIds ?? (shownId ? [shownId] : []);
      const before = runningBefore ?? store.runningIds();
      // A reply that a kept state still shows as running may have ended long ago
      runningBefore = isKept ? before : null;
      const finishedIds = before.filter((id) => !runningIds.includes(id));
      latestApprovalId = st.pendingApproval?.id ?? null;
      latestQuestionId = st.pendingQuestion?.id ?? null;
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
        store.remoteHiddenThreads.set(st.hiddenThreads ?? 0);
        const incomingQueued = st.queued ?? [];
        const pendingLocalQueued = store
          .queued()
          .filter(
            (q) =>
              q.id.startsWith("opt-q-") &&
              !incomingQueued.some(
                (dq) =>
                  dq.sessionId === q.sessionId &&
                  (dq.text === q.text ||
                    (Math.min(dq.text.length, q.text.length) >= 200 &&
                      (dq.text.startsWith(q.text) || q.text.startsWith(dq.text)))),
              ),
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
                if (answeredApprovalId === incoming.id) answeredApprovalId = "";
                if (
                  !disposed &&
                  latestApprovalId === incoming.id &&
                  store.approvals().length === 0 &&
                  store.remoteDesktop()?.url === cfg.url
                ) {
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
            resolve: (answer, isMessage) => {
              store.questions.set([]);
              answeredQuestionId = question.id;
              void sendRemoteAnswer(cfg, question.id, answer, isMessage ? card.sessionId : undefined).catch((err) => {
                if (answeredQuestionId === question.id) answeredQuestionId = "";
                if (
                  !disposed &&
                  latestQuestionId === question.id &&
                  store.questions().length === 0 &&
                  store.remoteDesktop()?.url === cfg.url
                ) {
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
        if (computerRun && run !== computerRun) {
          store.awaitedReports.set([]);
          store.unconfirmedReports.set([]);
        }
        computerRun = run;
      }
      for (const { id, about, text, isFailure } of st.reports ?? []) {
        if (seenReports.has(id)) continue;
        seenReports.add(id);
        if (seenReports.size > 200) {
          const oldest = seenReports.values().next().value;
          if (oldest !== undefined) seenReports.delete(oldest);
        }
        // Others are the answers to other phones
        const asked = [store.awaitedReports, store.unconfirmedReports].filter((ids) => ids().includes(about));
        if (asked.length === 0) continue;
        for (const ids of asked) ids.update((all) => all.filter((a) => a !== about));
        hooks.onReportSettled?.(about);
        if (text) showNotice(text, isFailure);
      }
      // The fresh one that follows says who really waits
      if (isKept) return;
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
        onStatus: (online, st, isKept) => {
          store.remoteConnected.set(online);
          applySnapshot(st, isKept);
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
      checkRemoteLink = (awayMs = 0) => connection.check(awayMs);
      pauseRemoteLink = () => connection.pause?.();
      cleanup(() => {
        disposed = true;
        checkRemoteLink = null;
        pauseRemoteLink = null;
        connection.close();
      });
      return;
    }

    let cancelled = false;
    let stateVersion = "";
    const retiredEpochs = new Set<string>();
    let held: HeldRemoteState = {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlightAbort: AbortController | null = null;
    let pollGen = 0;
    let consecutiveFailures = 0;
    let forceImmediateProbe = false;
    const poll = async () => {
      if (cancelled) return;
      timer = null;
      // Pause LAN polling while backgrounded on mobile; checkRemoteLink resumes on foreground
      if (untracked(() => lifecycle()) !== "active") {
        return;
      }
      const gen = ++pollGen;
      const ac = new AbortController();
      inFlightAbort = ac;
      let nextDelay = 1200;
      const isImmediateProbe = forceImmediateProbe;
      forceImmediateProbe = false;
      try {
        if (untracked(() => store.remoteStateStale())) {
          stateVersion = "";
          held = {};
          store.remoteStateStale.set(false);
        }
        // Never hold a 15s long-poll while offline, recovering, or probing on foreground wake
        const wantLongPoll =
          Boolean(stateVersion) &&
          consecutiveFailures === 0 &&
          !isImmediateProbe &&
          untracked(() => store.remoteConnected());
        const pollStartedAt = Date.now();
        const res = await fetchRemoteDesktopStatus(
          cfg,
          stateVersion,
          held,
          ac.signal,
          wantLongPoll ? 15_000 : 0,
          retiredEpochs,
        );
        const elapsedMs = Date.now() - pollStartedAt;
        if (cancelled || gen !== pollGen || ac.signal.aborted) return;
        inFlightAbort = null;
        consecutiveFailures = 0;
        if (res.state && isNewerStateVersion(res.version, stateVersion, retiredEpochs)) {
          recordEpochTransition(stateVersion, res.version, retiredEpochs);
          stateVersion = res.version ?? "";
          applySnapshot(res.state);
        }
        store.remoteConnected.set(true);
        store.remoteLastError.set("");
        if (res.rttMs) store.remoteRttMs.set(res.rttMs);
        if (res.capabilities) store.remoteHostCapabilities.set(res.capabilities);
        if (res.state) {
          nextDelay = store.isGenerating() ? 60 : 120;
        } else if (wantLongPoll && elapsedMs >= 2000) {
          nextDelay = 120;
        } else {
          nextDelay = store.isGenerating() ? 350 : 1200;
        }
      } catch (err) {
        if (inFlightAbort === ac) inFlightAbort = null;
        // Aborted intentionally on background pause or immediate foreground re-probe
        if (cancelled || gen !== pollGen || ac.signal.aborted) return;
        consecutiveFailures += 1;
        store.remoteConnected.set(false);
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
        const host = formatDisplayRemoteHost(cfg.url).host || cfg.url;
        store.remoteLastError.set(tr(store.locale(), "mobileNav.errorUnreachable", { host }));
        nextDelay = consecutiveFailures === 1 ? 800 : 2500;
      }
      if (!cancelled && gen === pollGen) {
        timer = setTimeout(() => void poll(), nextDelay);
      }
    };
    void poll();
    pauseRemoteLink = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (inFlightAbort) {
        inFlightAbort.abort();
        inFlightAbort = null;
      }
    };
    checkRemoteLink = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      // Abort any zombie fetch frozen during backgrounding so resume probes immediately at 0ms without 15s wait
      forceImmediateProbe = true;
      if (inFlightAbort) {
        inFlightAbort.abort();
        inFlightAbort = null;
      }
      void poll();
    };
    cleanup(() => {
      disposed = true;
      checkRemoteLink = null;
      pauseRemoteLink = null;
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (inFlightAbort) inFlightAbort.abort();
    });
  });

  // Immediately re-probe when an optimistic remote toggle/command fails and marks state stale
  effect(() => {
    if (!store.remoteStateStale()) return;
    checkRemoteLink?.(0);
  });
}
