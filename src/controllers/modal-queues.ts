import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { tr } from "../i18n";
import { pushAppNotification } from "../notifications";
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
  >,
): ModalQueues {
  const sessionApprovedTools = new Map<string, Set<string>>();
  const requestingSessionId = () => store.generatingSessionId() ?? store.activeSessionId();

  const approvalQueue: Array<{
    req: ApprovalRequest;
    sessionId: string;
    resolve: (o: ApprovalOutcome) => void;
  }> = [];
  const pumpApprovalQueue = () => {
    if (store.pendingApproval() || approvalQueue.length === 0) return;
    const next = approvalQueue.shift()!;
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
    if (
      req.scopeKey &&
      req.riskLevel !== "high" &&
      sessionApprovedTools.get(sessionId)?.has(req.scopeKey)
    ) {
      return Promise.resolve({ decision: "allow-session" });
    }
    pushAppNotification({
      category: "approval",
      title: tr(store.locale(), "notifications.approvalRequired", { tool: req.toolName }),
      body: req.summary,
      sessionId,
      osNotify: true,
    });
    return new Promise<ApprovalOutcome>((resolve) => {
      approvalQueue.push({ req, sessionId, resolve });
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
    pushAppNotification({
      category: "approval",
      title: tr(store.locale(), "notifications.questionWaiting"),
      body: question,
      sessionId: requestingSessionId(),
      osNotify: true,
    });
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
