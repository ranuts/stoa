import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import { isLiveFactQuery } from "./agent-runner";
import type { WebSetupDecision } from "./components/WebSetupModal";
import { createModalQueues } from "./controllers/modal-queues";
import type { ApprovalOutcome, ApprovalRequest } from "./harness";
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
      req: ApprovalRequest;
      resolve: (o: ApprovalOutcome) => void;
    } | null>(null);
    const pendingAskUser = signal<{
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

    const queues = createModalQueues({
      pendingApproval,
      pendingAskUser,
      pendingWebSetup,
      locale,
      activeSessionId,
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
  });
});
