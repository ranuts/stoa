import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { pushAppNotification } from "../notifications";
import type { AppStore } from "../store/useAppStore";

export interface ModalQueues {
  requestToolApproval: (req: ApprovalRequest) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[]) => Promise<string>;
  requestWebSetup: (query: string) => Promise<WebSetupDecision>;
  clearSessionApprovals: () => void;
}

/**
 * FIFO promise-backed HITL modal queues for Tool Approval, AskUser, and Web Setup.
 * Guarantees concurrent tool calls never overwrite an active modal prompt and
 * remembers non-high-risk "allow-session" scopes for the lifetime of the session.
 */
export function createModalQueues(
  store: Pick<
    AppStore,
    "pendingApproval" | "pendingAskUser" | "pendingWebSetup" | "locale" | "activeSessionId"
  >,
): ModalQueues {
  const sessionApprovedTools = new Set<string>();

  const approvalQueue: Array<{ req: ApprovalRequest; resolve: (o: ApprovalOutcome) => void }> = [];
  const pumpApprovalQueue = () => {
    if (store.pendingApproval() || approvalQueue.length === 0) return;
    const next = approvalQueue.shift()!;
    store.pendingApproval.set({
      req: next.req,
      resolve: (outcome) => {
        store.pendingApproval.set(null);
        if (
          outcome.decision === "allow-session" &&
          next.req.scopeKey &&
          next.req.riskLevel !== "high"
        ) {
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
    pushAppNotification({
      category: "approval",
      title:
        store.locale() === "zh"
          ? `需要审批：${req.toolName}`
          : `Approval needed: ${req.toolName}`,
      body: req.summary,
      sessionId: store.activeSessionId(),
      osNotify: true,
    });
    return new Promise<ApprovalOutcome>((resolve) => {
      approvalQueue.push({ req, resolve });
      pumpApprovalQueue();
    });
  }

  const askUserQueue: Array<{ question: string; options: string[]; resolve: (a: string) => void }> =
    [];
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

  return {
    requestToolApproval,
    requestAskUser,
    requestWebSetup,
    clearSessionApprovals: () => sessionApprovedTools.clear(),
  };
}
