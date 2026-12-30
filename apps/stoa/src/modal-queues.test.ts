import { describe, expect, test } from "nsh/test";
import { isLiveFactQuery } from "./harness/agent-runner";
import { createModalQueues } from "./controllers/modal-queues";
import { createAppStore } from "./store/useAppStore";
import type { ApprovalRequest } from "./harness";
import {
  appNotifications,
  clearAllNotifications,
  unreadNotificationCount,
} from "./notifications";
import {
  getDailyUsageSummary,
  recordProviderSuccess,
  resetProviderPoolForTests,
} from "./inference/provider-pool";
import { selectToolsForTurn } from "./harness/tools/schema";

function makeQueues() {
  const store = createAppStore(false);
  store.locale.set("en");
  const open = store.activeSessionId();
  return { store, open, queues: createModalQueues(store) };
}

const shellCall: ApprovalRequest = {
  toolName: "run_shell",
  summary: "Run shell command",
  detail: "$ npm test\nsecond line",
  riskLevel: "normal",
};

describe("Modal queues & local small-model optimizations", () => {
  test("local tool pruning hides open_app_or_url & run_applescript unless requested, and isLiveFactQuery detects live queries", () => {
    const pruned = selectToolsForTurn({
      toolsEnabled: true,
      webSearchEnabled: false,
      canWebSearch: false,
      hasWorkspace: false,
      permissionMode: "ask",
      userText: "今天股市怎么样",
      routeTarget: "local",
      platform: "macos",
    }).map((t) => t.function.name);
    expect(pruned).not.toContain("open_app_or_url");
    expect(pruned).not.toContain("run_applescript");

    const explicit = selectToolsForTurn({
      toolsEnabled: true,
      webSearchEnabled: false,
      canWebSearch: false,
      hasWorkspace: false,
      permissionMode: "ask",
      userText: "请帮我打开 Safari 浏览器",
      routeTarget: "local",
      platform: "macos",
    }).map((t) => t.function.name);
    expect(explicit).toContain("open_app_or_url");

    expect(isLiveFactQuery("今天股市怎么样")).toBe(true);
    expect(isLiveFactQuery("What is the latest Bitcoin price today?")).toBe(true);
    expect(isLiveFactQuery("Explain quicksort in TypeScript")).toBe(false);
  });

  test("the requests of a thread are asked one after another, and a grant is remembered for that thread", async () => {
    const { store, open, queues } = makeQueues();
    const { pendingApproval, pendingAskUser } = store;

    const p1 = queues.requestAskUser("Q1?", ["A"], open);
    const p2 = queues.requestAskUser("Q2?", ["B"], open);
    expect(pendingAskUser()?.question).toBe("Q1?");
    pendingAskUser()?.resolve("A");
    expect(await p1).toBe("A");
    expect(pendingAskUser()?.question).toBe("Q2?");
    pendingAskUser()?.resolve("B");
    expect(await p2).toBe("B");
    expect(pendingAskUser()).toBeNull();

    const write: ApprovalRequest = {
      toolName: "write_text_file",
      summary: "Write file",
      detail: "a.txt",
      riskLevel: "normal",
      scopeKey: "write:a.txt",
    };
    const calls = [1, 2, 3].map(() => queues.requestToolApproval(write, open));
    pendingApproval()?.resolve({ decision: "allow-session" });
    // Those of the same step that need the same grant have it now
    expect((await Promise.all(calls)).map((o) => o.decision)).toEqual(Array(3).fill("allow-session"));
    expect((await queues.requestToolApproval(write, open)).decision).toBe("allow-session");
    expect(pendingApproval()).toBeNull();

    void queues.requestToolApproval(write, "another");
    expect(pendingApproval()?.sessionId).toBe("another");
  });

  test("two threads ask side by side: the open one comes first, and stopping one leaves the other's request", async () => {
    const { store, open, queues } = makeQueues();
    const theirs = queues.requestToolApproval({ ...shellCall, detail: "theirs" }, "another");
    expect(store.pendingApproval()?.sessionId).toBe("another");
    const ours = queues.requestToolApproval({ ...shellCall, detail: "ours" }, open);
    const question = queues.requestAskUser("Q?", [], open);
    expect(store.pendingApproval()?.req.detail).toBe("ours");
    expect(store.taskActivity().needsUserIds.includes("another")).toBe(true);

    queues.cancelPendingPrompts(open);
    expect((await ours).decision).toBe("deny");
    expect(await question).toBe("");
    expect(store.pendingApproval()?.req.detail).toBe("theirs");
    store.pendingApproval()?.resolve({ decision: "allow-once" });
    expect((await theirs).decision).toBe("allow-once");
  });

  test("a request stays unread in the list until it is answered, however it is answered", async () => {
    clearAllNotifications();
    const { store, open, queues } = makeQueues();
    const approval = queues.requestToolApproval(shellCall, open);
    const repeated = queues.requestToolApproval(shellCall, open);
    const question = queues.requestAskUser("Which folder?", [], open);
    expect(appNotifications().map((n) => n.title)).toEqual([
      "Stoa has a question for you",
      "Run this command?",
      "Run this command?",
    ]);
    expect(appNotifications()[1]?.body).toBe("$ npm test");
    expect(unreadNotificationCount()).toBe(3);

    store.pendingApproval()?.resolve({ decision: "allow-once" });
    expect((await approval).decision).toBe("allow-once");
    expect(unreadNotificationCount()).toBe(2);

    // Stopping the reply answers what is open and what still waits behind it
    queues.cancelPendingPrompts();
    await Promise.all([repeated, question]);
    expect(unreadNotificationCount()).toBe(0);
    expect(appNotifications().length).toBe(3);
  });

  test("getDailyUsageSummary aggregates local token savings and cloud use", () => {
    resetProviderPoolForTests();
    const now = Date.now();
    recordProviderSuccess("local", { wallMs: 500, predictedN: 2000 }, now);
    recordProviderSuccess("openai", { wallMs: 800, predictedN: 1000 }, now);
    const summary = getDailyUsageSummary(now);
    expect(summary.localRequests).toBe(1);
    expect(summary.localOutputTokens).toBe(2000);
    expect(summary.cloudRequests).toBe(1);
    expect(summary.cloudOutputTokens).toBe(1000);
    expect(summary.estimatedLocalSavedUsd).toBeCloseTo(0.03, 4);
  });
});
