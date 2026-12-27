import * as fs from "fs/promises";
import { afterEach, beforeEach, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { deleteSessionsWithUndo } from "./controllers/session-actions";
import { createTurnController } from "./controllers/turn-controller";
import { loadPersistedState, savePersistedState } from "./storage";
import { createAppStore, makeSession, snapshotAppStore, type AppStore } from "./store/useAppStore";
import { removeTestDir } from "./test-fs";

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
