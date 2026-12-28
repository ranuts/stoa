import * as fs from "fs/promises";
import { afterEach, beforeEach, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { deleteSessionsWithUndo } from "../controllers/session-actions";
import { checkTasks, runTask } from "../controllers/scheduler";
import { createTurnController } from "../controllers/turn-controller";
import type { TaskRecord } from "../schedule";
import { loadPersistedState, savePersistedState } from "../storage";
import { createAppStore, makeSession, nextId, snapshotAppStore, type AppStore } from "../store/useAppStore";
import { removeTestDir } from "../test-fs";
import type { ChatMessage } from "../types";

const originalFetch = globalThis.fetch;
let dir = "";

beforeEach(async () => {
  dir = `${process.dataDir || os.homedir()}/.stoa-turn-test-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(dir, { recursive: true });
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  await removeTestDir(dir);
});

const sse = (...deltas: string[]) =>
  deltas.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("");

function cloudStore(): AppStore {
  const store = createAppStore(false);
  store.sessions.set([makeSession("Thread")]);
  store.activeSessionId.set(store.sessions()[0].id);
  store.routeTarget.set("cloud");
  store.webSearchEnabled.set(false);
  store.cloudConfig.set({ baseUrl: "https://fake.test/v1", apiKey: "k", model: "fake-model" });
  return store;
}

const controllerFor = (store: AppStore) =>
  createTurnController({
    desktop: true,
    store,
    updateSession: (id, fn) =>
      store.sessions.update((list) => list.map((s) => (s.id === id ? fn(s) : s))),
    openDrawer: () => undefined,
    showNotice: () => undefined,
    executeSlashCommand: () => undefined,
    requestToolApproval: async () => ({ decision: "deny" }),
    requestAskUser: async () => "",
    requestWebSetup: async () => "local-only",
    onToggleChromeMcp: async () => undefined,
    onRefreshModelsAndGgufs: async () => undefined,
    onStartModel: async () => null,
    onNotifyIfBackground: () => undefined,
    onActivity: () => undefined,
    consumeIdleUnloadedModelId: () => null,
    cancelPendingPrompts: () => undefined,
  });

test("a question and its streamed answer are both there after a restart", async () => {
  globalThis.fetch = (async () => new Response(`${sse("Four", "teen.")}data: [DONE]\n\n`)) as typeof fetch;
  const store = cloudStore();
  await controllerFor(store).sendPrompt("What is 7 + 7?", store.activeSessionId(), []);
  expect(store.isGenerating()).toBe(false);
  await savePersistedState(snapshotAppStore(store), dir);
  const messages = (await loadPersistedState(dir))!.sessions[0].messages;
  expect(messages.map((m) => [m.role, m.content])).toEqual([
    ["user", "What is 7 + 7?"],
    ["assistant", "Fourteen."],
  ]);
});

test("a save in the middle of an answer keeps the question and the text so far", async () => {
  let finish: () => void = () => undefined;
  const encoder = new TextEncoder();
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sse("The first half")));
          finish = () => {
            controller.enqueue(encoder.encode(`${sse(" and the rest.")}data: [DONE]\n\n`));
            controller.close();
          };
        },
      }),
    )) as typeof fetch;
  const store = cloudStore();
  const turns = controllerFor(store);
  const running = turns.sendPrompt("Go on", store.activeSessionId(), []);
  const saved = async () => {
    await savePersistedState(snapshotAppStore(store, turns.waitingEntries()), dir);
    return (await loadPersistedState(dir))!.sessions[0].messages;
  };
  for (let i = 0; i < 100 && (await saved())[1]?.content !== "The first half"; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const midway = await saved();
  expect(midway[0].content).toBe("Go on");
  expect(midway[1].content).toBe("The first half");
  finish();
  await running;
  expect((await saved())[1].content).toBe("The first half and the rest.");
});

test("deleting a thread in the middle of an answer and undoing it loses nothing", async () => {
  const encoder = new TextEncoder();
  const asked: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    asked.push(String(init?.body));
    if (asked.length > 1) return new Response(`${sse("Second answer.")}data: [DONE]\n\n`);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sse("The first half")));
          init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
        },
      }),
    );
  }) as typeof fetch;
  const store = cloudStore();
  const id = store.activeSessionId();
  const turns = controllerFor(store);
  const turn = turns.sendPrompt("Tell me", id, []);
  for (let i = 0; i < 100 && store.streamingOverlay()?.content !== "The first half"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await turns.sendPrompt("And then?", id, []);
  const undo = deleteSessionsWithUndo(store, [id]);
  const queueAgain = turns.discardSessions([id]);
  await turn;
  undo();
  queueAgain();
  for (let i = 0; i < 100 && (store.isGenerating() || asked.length < 2); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const messages = store.sessions().find((s) => s.id === id)?.messages ?? [];
  expect(messages.map((m) => m.content)).toEqual(["Tell me", "The first half", "And then?", "Second answer."]);
  expect(messages[1].interrupted).toBe(true);
});

test("a new run of a task gets the last answer but not the steps of a failed run; a retry gets them", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    asked.push(String(init?.body));
    return new Response(`${sse("Done.")}data: [DONE]\n\n`);
  }) as typeof fetch;
  const run = async (last: Partial<ChatMessage>, isRetry = false) => {
    const store = cloudStore();
    const threadId = store.activeSessionId();
    const say = (role: "user" | "assistant", content: string): ChatMessage => ({ id: nextId("m"), role, content });
    const old = `${"Old news. ".repeat(40)}The oldest detail`;
    const messages = [
      say("user", "Read the news"),
      say("assistant", old),
      say("user", "Read the news"),
      { ...say("assistant", `${"New news. ".repeat(40)}The latest detail`), ...last },
    ];
    store.sessions.update((list) => list.map((s) => ({ ...s, messages })));
    const lastRunAt = Date.now() - 1000;
    const planned: Partial<TaskRecord> = isRetry
      ? { lastRunAt, runMessageId: messages[2].id, retry: { runAt: lastRunAt, count: 0, at: Date.now() - 1 } }
      : {};
    store.scheduledTasks.set([
      { id: "t", title: "News", prompt: "Read the news", intervalMins: 60, enabled: true, threadId, ...planned },
    ]);
    const turns = controllerFor(store);
    const sent: Array<Promise<void>> = [];
    const send = (prompt: string, id: string) => sent.push(turns.sendPrompt(prompt, id, []));
    if (isRetry) checkTasks(store, send, Date.now());
    else runTask(store, store.scheduledTasks()[0], send);
    await Promise.all(sent);
    expect(store.activeSession().messages.length).toBe(6);
    return asked.at(-1) ?? "";
  };
  const finished = await run({});
  expect(finished).toContain("The latest detail");
  expect(finished).not.toContain("The oldest detail");

  const toolCalls = [{ id: "t1", name: "run_shell", args: "{}", result: "yesterday's result" }];
  const failed = { error: "offline", toolCalls };
  expect(await run(failed)).not.toContain("yesterday's result");
  expect(await run(failed, true)).toContain("yesterday's result");
});

test("each version of a reply keeps how it ended", async () => {
  globalThis.fetch = (async () => new Response(`${sse("Whole answer.")}data: [DONE]\n\n`)) as typeof fetch;
  const store = cloudStore();
  store.sessions.update((list) =>
    list.map((s) => ({
      ...s,
      messages: [
        { id: "u", role: "user" as const, content: "Tell me" },
        { id: "a", role: "assistant" as const, content: "Half an ans", truncated: true },
      ],
    })),
  );
  const turns = controllerFor(store);
  await turns.handleRegenerate("a");
  const reply = () => store.activeSession().messages[1];
  expect(reply().truncated).toBe(undefined);
  turns.handleSwitchVersion(reply().id, 0);
  expect([reply().content, reply().truncated]).toEqual(["Half an ans", true]);
  turns.handleSwitchVersion(reply().id, 1);
  expect([reply().content, reply().truncated]).toEqual(["Whole answer.", undefined]);
});
