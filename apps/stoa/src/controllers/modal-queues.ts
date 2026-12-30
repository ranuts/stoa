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
  requestToolApproval: (req: ApprovalRequest) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[]) => Promise<string>;
  requestWebSetup: (query: string) => Promise<WebSetupDecision>;
  /** Forgets "allow for this session" grants, for one thread or for all of them. */
  clearSessionApprovals: (sessionId?: string) => void;
  /** Closes every open or waiting dialog with its safe default. */
  cancelPendingPrompts: () => void;
}

/**
 * FIFO promise-backed HITL modal queues for Tool Approval, AskUser, and Web Setup.
 * Guarantees concurrent tool calls never overwrite an active modal prompt and
 * remembers non-high-risk "allow-session" scopes for the lifetime of the session.
 */
export function createModalQueues(
  store: Pick<
    AppStore,
    | "pendingApproval"
    | "pendingAskUser"
    | "pendingWebSetup"
    | "locale"
    | "activeSessionId"
    | "generatingSessionId"
    | "drawerOpen"
    | "mainView"
  > &
    AlertSettings,
): ModalQueues {
  const sessionApprovedTools = new Map<string, Set<string>>();
  const requestingSessionId = () => store.generatingSessionId() ?? store.activeSessionId();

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

  const approvalQueue: Array<{
    req: ApprovalRequest;
    sessionId: string;
    resolve: (o: ApprovalOutcome) => void;
  }> = [];
  const isGranted = (sessionId: string, req: ApprovalRequest): boolean =>
    Boolean(req.scopeKey && req.riskLevel !== "high" && sessionApprovedTools.get(sessionId)?.has(req.scopeKey));
  const pumpApprovalQueue = () => {
    if (store.pendingApproval() || approvalQueue.length === 0) return;
    const next = approvalQueue.shift()!;
    // Two calls of one step can need the same grant
    if (isGranted(next.sessionId, next.req)) {
      next.resolve({ decision: "allow-session" });
      pumpApprovalQueue();
      return;
    }
    store.pendingApproval.set({
      id: `approval-${crypto.randomUUID()}`,
      req: next.req,
      resolve: (outcome) => {
        store.pendingApproval.set(null);
        if (
          outcome.decision === "allow-session" &&
          next.req.scopeKey &&
          next.req.riskLevel !== "high"
        ) {
          const granted = sessionApprovedTools.get(next.sessionId) ?? new Set<string>();
          granted.add(next.req.scopeKey);
          sessionApprovedTools.set(next.sessionId, granted);
        }
        next.resolve(outcome);
        pumpApprovalQueue();
      },
    });
  };

  function requestToolApproval(req: ApprovalRequest): Promise<ApprovalOutcome> {
    const sessionId = requestingSessionId();
    if (isGranted(sessionId, req)) {
      return Promise.resolve({ decision: "allow-session" });
    }
    return new Promise<ApprovalOutcome>((resolve) => {
      const title = approvalQuestion(req, store.locale());
      const body = req.detail.split("\n", 1)[0];
      approvalQueue.push({
        req,
        sessionId,
        resolve: announce({ kind: "approval", title, body, sessionId }, resolve),
      });
      pumpApprovalQueue();
    });
  }

  const askUserQueue: Array<{ question: string; options: string[]; resolve: (a: string) => void }> =
    [];
  const pumpAskUserQueue = () => {
    if (store.pendingAskUser() || askUserQueue.length === 0) return;
    const next = askUserQueue.shift()!;
    store.pendingAskUser.set({
      id: `question-${crypto.randomUUID()}`,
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
      const title = tr(store.locale(), "notifications.questionWaiting");
      const sessionId = requestingSessionId();
      askUserQueue.push({
        question,
        options,
        resolve: announce({ kind: "question", title, body: question, sessionId }, resolve),
      });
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

  return {
    requestToolApproval,
    requestAskUser,
    requestWebSetup,
    clearSessionApprovals: (sessionId) => {
      if (sessionId === undefined) sessionApprovedTools.clear();
      else sessionApprovedTools.delete(sessionId);
    },
    cancelPendingPrompts: () => {
      for (const item of approvalQueue.splice(0)) item.resolve({ decision: "deny" });
      for (const item of askUserQueue.splice(0)) item.resolve("");
      for (const item of webSetupQueue.splice(0)) item.resolve("local-only");
      store.pendingApproval()?.resolve({ decision: "deny" });
      store.pendingAskUser()?.resolve("");
      store.pendingWebSetup()?.resolve("local-only");
    },
  };
}
