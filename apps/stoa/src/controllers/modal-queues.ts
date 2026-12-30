import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { tr } from "../i18n";
import { approvalQuestion } from "../components/task/approval-text";
import {
  isThreadOnScreen,
  markNotificationRead,
  notifyUser,
  type AlertSettings,
} from "../notifications";
import type { AppStore } from "../store/useAppStore";

export interface ModalQueues {
  requestToolApproval: (req: ApprovalRequest, sessionId: string) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[], sessionId: string) => Promise<string>;
  requestWebSetup: (query: string, sessionId: string) => Promise<WebSetupDecision>;
  /** Forgets "allow for this session" grants, for one thread or for all of them. */
  clearSessionApprovals: (sessionId?: string) => void;
  /** Answers what waits for the user with its safe default, for one thread or for all of them. */
  cancelPendingPrompts: (sessionId?: string) => void;
}

/**
 * What replies ask the user: approvals, questions, and the web search setup. Every request stays in
 * its list until it is answered, so those of several threads can wait side by side, and
 * "allow for this session" is remembered for the thread it was given in, except for risky calls.
 */
export function createModalQueues(
  store: Pick<
    AppStore,
    "approvals" | "questions" | "webSetups" | "locale" | "activeSessionId" | "drawerOpen" | "mainView"
  > &
    AlertSettings,
): ModalQueues {
  const sessionApprovedTools = new Map<string, Set<string>>();

  /** Lists the request, and marks it read once `resolve` runs, so it never looks open after that. */
  function announce<T>(
    ask: { kind: "approval" | "question"; title: string; body: string; sessionId: string },
    resolve: (value: T) => void,
  ): (value: T) => void {
    const onScreen = isThreadOnScreen(store, ask.sessionId);
    const entry = notifyUser(store, { ...ask, onScreen });
    return (value) => {
      markNotificationRead(entry.id);
      resolve(value);
    };
  }

  const isGranted = (sessionId: string, req: ApprovalRequest): boolean =>
    Boolean(req.scopeKey && req.riskLevel !== "high" && sessionApprovedTools.get(sessionId)?.has(req.scopeKey));

  function requestToolApproval(req: ApprovalRequest, sessionId: string): Promise<ApprovalOutcome> {
    if (isGranted(sessionId, req)) return Promise.resolve({ decision: "allow-session" });
    return new Promise<ApprovalOutcome>((resolve) => {
      const title = approvalQuestion(req, store.locale());
      const body = req.detail.split("\n", 1)[0];
      const answer = announce({ kind: "approval", title, body, sessionId }, resolve);
      const id = `approval-${crypto.randomUUID()}`;
      store.approvals.update((list) => [
        ...list,
        {
          id,
          sessionId,
          req,
          resolve: (outcome) => {
            if (!store.approvals().some((a) => a.id === id)) return;
            store.approvals.update((now) => now.filter((a) => a.id !== id));
            const isGrant = outcome.decision === "allow-session" && req.scopeKey && req.riskLevel !== "high";
            if (isGrant && req.scopeKey) {
              const granted = sessionApprovedTools.get(sessionId) ?? new Set<string>();
              sessionApprovedTools.set(sessionId, granted.add(req.scopeKey));
            }
            answer(outcome);
            if (!isGrant) return;
            // Two calls of one step can need the same grant
            const next = store.approvals().find((a) => a.sessionId === sessionId && isGranted(sessionId, a.req));
            next?.resolve({ decision: "allow-session" });
          },
        },
      ]);
    });
  }

  function requestAskUser(question: string, options: string[], sessionId: string): Promise<string> {
    return new Promise<string>((resolve) => {
      const title = tr(store.locale(), "notifications.questionWaiting");
      const reply = announce({ kind: "question", title, body: question, sessionId }, resolve);
      const id = `question-${crypto.randomUUID()}`;
      store.questions.update((list) => [
        ...list,
        {
          id,
          sessionId,
          question,
          options,
          resolve: (answer) => {
            store.questions.update((now) => now.filter((q) => q.id !== id));
            reply(answer);
          },
        },
      ]);
    });
  }

  function requestWebSetup(query: string, sessionId: string): Promise<WebSetupDecision> {
    return new Promise<WebSetupDecision>((resolve) => {
      const setup = {
        sessionId,
        query,
        resolve: (decision: WebSetupDecision) => {
          store.webSetups.update((now) => now.filter((w) => w !== setup));
          resolve(decision);
        },
      };
      store.webSetups.update((list) => [...list, setup]);
    });
  }

  return {
    requestToolApproval,
    requestAskUser,
    requestWebSetup,
    clearSessionApprovals: (sessionId) => {
      if (sessionId === undefined) sessionApprovedTools.clear();
      else sessionApprovedTools.delete(sessionId);
    },
    cancelPendingPrompts: (sessionId) => {
      const isMeant = (ask: { sessionId: string }) => sessionId === undefined || ask.sessionId === sessionId;
      for (const ask of store.approvals().filter(isMeant)) ask.resolve({ decision: "deny" });
      for (const ask of store.questions().filter(isMeant)) ask.resolve("");
      for (const ask of store.webSetups().filter(isMeant)) ask.resolve("local-only");
    },
  };
}
