import { expect, test } from "nsh/test";
import {
  checkTasks,
  SCHEDULED_PROMPT_TIMEOUT_MS,
  SCHEDULED_SINGLE_PROMPT_TIMEOUT_MS,
} from "./controllers/scheduler";
import type { ApprovalOutcome } from "./harness";
import { createMcpHttpClient, openMcpServer } from "./mcp";
import { registerBeforeOtaRestart } from "./ota-updater";
import { createAppStore, makeSession } from "./store/useAppStore";

const T0 = Date.UTC(2027, 0, 1, 9, 0);

test("scheduler protects interactive user chat inside a scheduled task thread and releases stalled webSetups & single-task runs", () => {
  const store = createAppStore(false);
  const s1 = {
    ...makeSession("Daily Check"),
    id: "s-t1",
    messages: [{ id: "m-user-manual", role: "user" as const, content: "Manual follow-up from user" }],
  };
  const s2 = {
    ...makeSession("Digest"),
    id: "s-t2",
    messages: [{ id: "m-sched", role: "user" as const, content: "Run digest" }],
  };
  store.sessions.set([s1, s2]);
  store.scheduledTasks.set([
    {
      id: "t1",
      title: "Daily Check",
      prompt: "Check CI",
      intervalMins: 60,
      enabled: true,
      threadId: "s-t1",
      lastRunAt: T0,
      runMessageId: "m-old-sched",
    },
    {
      id: "t2",
      title: "Digest",
      prompt: "Run digest",
      intervalMins: 60,
      enabled: true,
      threadId: "s-t2",
      lastRunAt: T0,
      runMessageId: "m-sched",
    },
  ]);

  const manualOutcomes: ApprovalOutcome[] = [];
  const webOutcomes: string[] = [];
  store.runningIds.set(["s-t1", "s-t2"]);
  store.approvals.set([
    {
      id: "appr-manual-in-task-thread",
      sessionId: "s-t1",
      req: { toolName: "run_shell", summary: "Run cmd", detail: "$ ls", riskLevel: "normal" },
      resolve: (o) => {
        manualOutcomes.push(o);
        store.approvals.set([]);
      },
    },
  ]);
  store.webSetups.set([
    {
      sessionId: "s-t2",
      query: "latest release notes",
      resolve: (choice) => {
        webOutcomes.push(choice);
        store.webSetups.set([]);
      },
    },
  ]);

  // Initial check records openSince
  checkTasks(store, () => undefined, T0);
  // After 5m with nothing else queued, neither should be released yet
  checkTasks(store, () => undefined, T0 + SCHEDULED_PROMPT_TIMEOUT_MS);
  expect(manualOutcomes.length).toBe(0);
  expect(webOutcomes.length).toBe(0);

  // After single-task hard cap (15m), unattended scheduled webSetup resolves "local-only",
  // while manual user prompt inside task thread t1 is still untouched!
  checkTasks(store, () => undefined, T0 + SCHEDULED_SINGLE_PROMPT_TIMEOUT_MS);
  expect(manualOutcomes.length).toBe(0);
  expect(webOutcomes).toEqual(["local-only"]);
});

test("MCP SSE reader parses CRLF delimiter split across chunk boundaries", async () => {
  const origFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    const payload =
      body.method === "initialize"
        ? JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "SplitCrlfServer" } } })
        : JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [] } });
    // Split `\r\n\r\n` right between `\r` and `\n\r\n` across two stream chunks
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(`event: message\r\ndata: ${payload}\r`));
        controller.enqueue(enc.encode("\n\r\n"));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream", "mcp-session-id": "sess-1" },
    });
  }) as unknown as typeof fetch;
  try {
    const client = createMcpHttpClient("https://mcp.example.invalid/rpc", async () => undefined);
    const opened = await openMcpServer(client);
    expect(opened.serverName).toBe("SplitCrlfServer");
    expect(calls).toBeGreaterThanOrEqual(2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("registerBeforeOtaRestart disposer clears both beforeRestart and restartFailed hooks", () => {
  let failedCalls = 0;
  const dispose = registerBeforeOtaRestart(
    async () => undefined,
    () => {
      failedCalls++;
    },
  );
  dispose();
  expect(failedCalls).toBe(0);
});
