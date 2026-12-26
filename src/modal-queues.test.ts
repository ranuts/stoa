import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import { isLiveFactQuery } from "./agent-runner";
import type { WebSetupDecision } from "./components/WebSetupModal";
import { createModalQueues } from "./controllers/modal-queues";
import type { ApprovalOutcome, ApprovalRequest } from "./harness";
import {
  getDailyUsageSummary,
  recordProviderSuccess,
  resetProviderPoolForTests,
} from "./provider-pool";
import { selectToolsForTurn } from "./tools/schema";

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

  test("createModalQueues serializes concurrent HITL requests in FIFO order and caches non-high session approvals", async () => {
    const pendingApproval = signal<{
      id: string;
      req: ApprovalRequest;
      resolve: (o: ApprovalOutcome) => void;
    } | null>(null);
    const pendingAskUser = signal<{
      id: string;
      question: string;
      options: string[];
      resolve: (a: string) => void;
    } | null>(null);
    const pendingWebSetup = signal<{
      query: string;
      resolve: (d: WebSetupDecision) => void;
    } | null>(null);
    const locale = signal<"en" | "zh">("en");
    const activeSessionId = signal("sess-1");
    const generatingSessionId = signal<string | null>(null);

    const queues = createModalQueues({
      pendingApproval,
      pendingAskUser,
      pendingWebSetup,
      locale,
      activeSessionId,
      generatingSessionId,
    });

    const p1 = queues.requestAskUser("Q1?", ["A"]);
    const p2 = queues.requestAskUser("Q2?", ["B"]);
    expect(pendingAskUser()?.question).toBe("Q1?");
    pendingAskUser()?.resolve("A");
    expect(await p1).toBe("A");
    expect(pendingAskUser()?.question).toBe("Q2?");
    pendingAskUser()?.resolve("B");
    expect(await p2).toBe("B");
    expect(pendingAskUser()).toBeNull();

    const a1 = queues.requestToolApproval({
      toolName: "write_text_file",
      summary: "Write file",
      detail: "a.txt",
      riskLevel: "normal",
      scopeKey: "write:a.txt",
    });
    expect(pendingApproval()?.req.toolName).toBe("write_text_file");
    pendingApproval()?.resolve({ decision: "allow-session" });
    expect((await a1).decision).toBe("allow-session");

    // Cached session approval resolves immediately without reopening modal
    const a2 = await queues.requestToolApproval({
      toolName: "write_text_file",
      summary: "Write file",
      detail: "a.txt",
      riskLevel: "normal",
      scopeKey: "write:a.txt",
    });
    expect(a2.decision).toBe("allow-session");
    expect(pendingApproval()).toBeNull();

    // The grant belongs to that thread; another one asks again
    const sameCall: ApprovalRequest = {
      toolName: "write_text_file",
      summary: "Write file",
      detail: "a.txt",
      riskLevel: "normal",
      scopeKey: "write:a.txt",
    };
    generatingSessionId.set("sess-2");
    const other = queues.requestToolApproval(sameCall);
    const waiting = queues.requestToolApproval(sameCall);
    const question = queues.requestAskUser("Q3?", ["C"]);
    expect(pendingApproval()?.req.detail).toBe("a.txt");

    // Stopping the turn denies what is open and what is still waiting
    queues.cancelPendingPrompts();
    expect((await other).decision).toBe("deny");
    expect((await waiting).decision).toBe("deny");
    expect(await question).toBe("");
    expect(pendingApproval()).toBeNull();
    expect(pendingAskUser()).toBeNull();
  });

  test("getDailyUsageSummary aggregates local token savings vs cloud spend", () => {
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
    expect(summary.estimatedCloudUsd).toBeCloseTo(0.015, 4);
  });
});
