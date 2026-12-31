import { checkTasks } from "./controllers/scheduler";
import { nextRetryAt } from "./schedule";
import { expect, test } from "nsh/test";
import { cliSessionForNext, cliWorkingDir, resumableCliSession } from "./cli-backend";
import { createTurnController, type TurnControllerHooks } from "./controllers/turn-controller";
import { isSameModelFile } from "./inference/engine";
import { addGathered, rememberFact } from "./harness/memory";
import { tr } from "./i18n";
import { buildLineDiff } from "./harness/hitl";
import {
  createAppStore,
  makeSession,
  snapshotAppStore,
  threadsForDisk,
  type AppStore,
} from "./store/useAppStore";
import { isUnreachableError } from "./inference/provider-pool";
import type { ChatMessage, Session } from "./types";

const user = (id: string, content = id): ChatMessage => ({ id, role: "user", content });
const reply = (id: string, content = id): ChatMessage => ({ id, role: "assistant", content });
const threadOf = (messages: ChatMessage[]): Session => ({ ...makeSession("Thread"), messages });

function controllerFor(store: AppStore, over: Partial<TurnControllerHooks> = {}) {
  return createTurnController({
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
    ...over,
  });
}

/** A store whose models cannot be reached, so every turn ends at once with an error. */
function offlineStore(session: Session): AppStore {
  const store = createAppStore(true);
  store.sessions.set([session]);
  store.activeSessionId.set(session.id);
  store.baseUrl.set("http://127.0.0.1:9");
  store.cloudConfig.set({ baseUrl: "http://127.0.0.1:9/v1", model: "far-model", apiKey: "k" });
  store.webSearchEnabled.set(false);
  store.toolsEnabled.set(false);
  store.autoRoute.set(false);
  return store;
}

test("a diff marks only the lines that changed, and says how many were left alone", () => {
  const body = Array.from({ length: 12 }, (_, i) => `line ${i}`);
  const diff = buildLineDiff(["first", ...body, "last"].join("\n"), ["FIRST", ...body, "LAST"].join("\n"));
  const changed = diff.split("\n").filter((l) => /^[-+] /.test(l));
  expect(changed).toEqual(["- first", "+ FIRST", "- last", "+ LAST"]);
  expect(diff).toContain("unchanged lines)");
});

test("a diff that has to be cut still shows what is added", () => {
  const many = (p: string) => Array.from({ length: 50 }, (_, i) => `${p}${i}`).join("\n");
  const lines = buildLineDiff(many("old"), many("new"), 10).split("\n");
  expect(lines.filter((l) => l.startsWith("- ")).length).toBe(5);
  expect(lines.filter((l) => l.startsWith("+ ")).length).toBe(5);
  expect(lines[lines.length - 1]).toContain("+90 more");
});

test("closing the app keeps the text that has arrived and the requests that waited", () => {
  const running = threadOf([user("u1"), reply("a1", "")]);
  const waiting = threadOf([]);
  const [first, second] = threadsForDisk(
    [running, waiting],
    {
      runningIds: [running.id],
      overlays: { [running.id]: { msgId: "a1", content: "half an answ", reasoning: "" } },
    },
    [{ id: "q1", sessionId: waiting.id, text: "next thing", images: [] }],
    "not started",
  );
  expect(first.messages[1].content).toBe("half an answ");
  expect(first.messages[1].interrupted).toBe(true);
  expect(second.title).toBe("next thing");
  expect(second.messages.map((m) => m.content)).toEqual(["next thing", ""]);
  expect(second.messages[1].error).toBe("not started");
  expect(running.messages[1].content).toBe("");
});

test("redoing an earlier reply leaves the thread and what followed untouched", async () => {
  const thread = threadOf([user("u1"), reply("a1"), user("u2"), reply("a2")]);
  const store = offlineStore(thread);
  store.routeTarget.set("cloud");
  await controllerFor(store).handleRegenerate("a1");
  const original = store.sessions().find((s) => s.id === thread.id);
  expect(original?.messages.map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);
  expect(store.activeSessionId()).not.toBe(thread.id);
  expect(store.activeSession().messages.map((m) => m.role)).toEqual(["user", "assistant"]);
});

test("redoing the newest reply stays in its thread", async () => {
  const thread = threadOf([user("u1"), reply("a1")]);
  const store = offlineStore(thread);
  store.routeTarget.set("cloud");
  await controllerFor(store).handleRegenerate("a1");
  expect(store.sessions().length).toBe(1);
  expect(store.activeSession().messages.length).toBe(2);
});

test("a CLI session is resumed only when it has seen everything before the new request", () => {
  const base: Session = {
    ...threadOf([user("u1"), reply("a1"), user("u2")]),
    cliSessionIds: { claude: "sid" },
    cliSyncedIds: { claude: "a1" },
  };
  expect(resumableCliSession(base, "claude")).toBe("sid");
  // Before the question is sent, the last answer is the last message
  const typing = { ...base, messages: base.messages.slice(0, -1) };
  expect([cliSessionForNext(typing, "claude"), cliSessionForNext(base, "claude")]).toEqual(["sid", undefined]);
  const viaOther = { ...base, messages: [...base.messages, reply("other"), user("u3")] };
  expect(resumableCliSession(viaOther, "claude")).toBe(undefined);
  const redone = { ...base, messages: base.messages.slice(0, 1) };
  expect(resumableCliSession(redone, "claude")).toBe(undefined);
});

test("a CLI starts in the chosen folder and nowhere else", () => {
  expect(cliWorkingDir("/Users/me/app", "/Users/me")).toBe("/Users/me/app");
  expect(() => cliWorkingDir("/Users/me2/app", "/Users/me")).toThrow("outside the home folder");
  expect(() => cliWorkingDir("/Users/me/../x", "/Users/me")).toThrow("outside the home folder");
  expect(cliWorkingDir("C:\\Users\\me\\app", "C:\\Users\\me")).toBe("C:\\Users\\me\\app");
  expect(cliWorkingDir("", "/Users/me")).toBe(undefined);
});

test("text too long for a local model asks before going to the cloud, whatever the answer", async () => {
  const asked: string[][] = [];
  const longText = "字".repeat(14_001);
  const run = async (answer: (options: string[]) => string) => {
    const store = offlineStore(threadOf([user("u1", longText), reply("a1")]));
    store.routeTarget.set("local");
    store.autoRoute.set(true);
    store.cachedModels.set({ [store.allModels()[0].id]: { modelPath: "/m.gguf" } });
    await controllerFor(store, {
      requestAskUser: async (_question, options) => {
        asked.push(options);
        return answer(options);
      },
    }).handleRegenerate("a1");
    return store.activeSession().messages.at(-1)?.error ?? "";
  };
  const local = await run((o) => o[1]);
  const cloud = await run((o) => o[0]);
  expect(asked.length).toBe(2);
  expect(local).not.toBe("");
  expect(cloud).not.toBe("");
});

test("a model that will not start keeps the request in the composer and out of the thread", async () => {
  const store = offlineStore(threadOf([user("u1"), reply("a1")]));
  store.routeTarget.set("local");
  const spec = store.allModels()[0];
  store.cachedModels.set({ [spec.id]: { modelPath: "/m.gguf" } });
  store.draft.set("hello");
  await controllerFor(store, { onStartModel: async () => "port is taken" }).sendPrompt();
  expect(store.draft()).toBe("hello");
  expect(store.activeSession().messages.length).toBe(2);
});

test("trying a failed reply again starts the local model first and says why it cannot", async () => {
  const failed: ChatMessage = { ...reply("a1", ""), error: "offline" };
  const store = offlineStore(threadOf([user("u1"), failed]));
  store.routeTarget.set("local");
  const spec = store.allModels()[1];
  store.cachedModels.set({ [spec.id]: { modelPath: "/m.gguf" } });
  const started: string[] = [];
  await controllerFor(store, {
    onStartModel: async (m) => {
      started.push(m.id);
      return "port is taken";
    },
  }).handleRegenerate("a1");
  expect(started).toEqual([spec.id]);
  expect(store.activeSession().messages[1].error).toBe("port is taken");
});

test("the parts of a split model count as the same file, other models do not", () => {
  expect(isSameModelFile("/m/a-00001-of-00003.gguf", "/m/a-00002-of-00003.gguf")).toBe(true);
  expect(isSameModelFile("/m/a.gguf", "/m/b.gguf")).toBe(false);
});

test("a request is saved while its local model is still starting", async () => {
  const store = offlineStore(threadOf([user("u1"), reply("a1")]));
  store.routeTarget.set("local");
  store.cachedModels.set({ [store.allModels()[0].id]: { modelPath: "/m.gguf" } });
  const saved: string[] = [];
  const turns = controllerFor(store, {
    onStartModel: async () => {
      if (saved.length === 0) await turns.sendPrompt("queued one", store.activeSessionId(), []);
      saved.push(JSON.stringify(snapshotAppStore(store, turns.waitingEntries())));
      return "no memory";
    },
  });
  store.draft.set("typed one");
  await turns.sendPrompt();
  while (saved.length < 2) await new Promise((r) => setTimeout(r, 5));
  expect(saved[0]).toContain("typed one");
  expect(saved[0]).toContain("queued one");
  expect(saved[1]).toContain("queued one");
});

test("a redo that fails keeps the earlier answer one step away", async () => {
  const store = offlineStore(threadOf([user("u1"), reply("a1", "good answer")]));
  store.routeTarget.set("cloud");
  const turns = controllerFor(store);
  await turns.handleRegenerate("a1");
  const failed = store.activeSession().messages[1];
  expect(failed.error).not.toBe(undefined);
  expect(failed.versions?.length).toBe(2);
  await turns.handleRegenerate(failed.id);
  const again = store.activeSession().messages[1];
  expect(again.versions?.length).toBe(2);
  turns.handleSwitchVersion(again.id, 0);
  expect(store.activeSession().messages[1].content).toBe("good answer");
});

test("a phone reads a reply again after the computer closed in the middle of it", () => {
  const running = { ...threadOf([user("u1"), reply("a1", "")]), updatedAt: 5 };
  const [saved] = threadsForDisk([running], { runningIds: [running.id], overlays: {} }, [], "");
  expect(saved.updatedAt).not.toBe(5);
});

test("no network is told apart from an answer that reports a problem", () => {
  expect(isUnreachableError("Network request failed: failed to lookup address")).toBe(true);
  expect(isUnreachableError("Failed to fetch")).toBe(true);
  expect(isUnreachableError("HTTP 401: invalid key")).toBe(false);
});

test("a scheduled run whose local model does not start is tried again like any failed run", async () => {
  const store = createAppStore(true);
  store.routeTarget.set("local");
  store.scheduledTasks.set([
    { id: "t", title: "News", prompt: "Read the news", intervalMins: 1440, enabled: true },
  ]);
  const turns = controllerFor(store, { onStartModel: async () => "Not enough memory" });
  const sends: Promise<unknown>[] = [];
  const now = new Date(2027, 0, 4, 9, 0).getTime();
  const tick = (mins: number) =>
    checkTasks(store, (prompt, id) => sends.push(Promise.resolve(turns.sendPrompt(prompt, id))), now + mins * 60_000);
  tick(0);
  await Promise.all(sends);
  expect(store.sessions()[0].messages.at(-1)?.error).toBeTruthy();
  // It has ended, so closing the app now leaves nothing to make up for
  expect(store.scheduledTasks()[0].openRun).toBe(undefined);
  tick(1);
  expect(nextRetryAt(store.scheduledTasks()[0])).toBe(now + 3 * 60_000);
});

test("going back to a failed version shows it as failed, with what puts it right", async () => {
  const failed: ChatMessage = {
    ...reply("a1", "Error: The key is wrong"),
    error: "The key is wrong",
    errorFix: "settings",
    versions: [{ content: "good answer" }, { content: "Error: The key is wrong" }],
    activeVersionIndex: 1,
  };
  const store = offlineStore(threadOf([user("u1"), failed]));
  const turns = controllerFor(store);
  const shown = () => store.activeSession().messages[1];
  turns.handleSwitchVersion("a1", 0);
  expect([shown().content, shown().error, shown().errorFix]).toEqual(["good answer", undefined, undefined]);
  turns.handleSwitchVersion("a1", 1);
  expect([shown().error, shown().errorFix]).toEqual(["The key is wrong", "settings"]);
});

test("a failed version saved by an older release is told from an answer about an error", () => {
  const old: ChatMessage = {
    ...reply("a1", "good answer"),
    versions: [
      { content: "good answer" },
      { content: "Error: offline" },
      { content: "Error: means it broke", metrics: { wallMs: 5 } },
    ],
    activeVersionIndex: 0,
  };
  const store = offlineStore(threadOf([user("u1"), old]));
  const turns = controllerFor(store);
  const errorOf = (index: number) => {
    turns.handleSwitchVersion("a1", index);
    return store.activeSession().messages[1].error;
  };
  expect([errorOf(1), errorOf(2), errorOf(0)]).toEqual(["offline", undefined, undefined]);
});

test("a retry while another request is starting says why nothing happens", async () => {
  const store = offlineStore(threadOf([user("u1"), { ...reply("a1", ""), error: "offline" }]));
  store.routeTarget.set("local");
  const notices: string[] = [];
  let started: (problem: string) => void = () => undefined;
  const turns = controllerFor(store, {
    showNotice: (m) => void notices.push(m),
    onStartModel: () => new Promise((resolve) => (started = resolve)),
  });
  store.cachedModels.set({ [store.allModels()[0].id]: { modelPath: "/m.gguf" } });
  const sending = turns.sendPrompt("something else", undefined, []);
  while (notices.length === 0) await new Promise((r) => setTimeout(r, 5));
  await turns.handleRegenerate("a1");
  expect(notices.at(-1)).toBe(tr(store.locale(), "notices.retryWhileBusy"));
  started("no memory");
  await sending;
});

test("a full memory takes what the user asks to remember, and names what had to go", async () => {
  const store = offlineStore(threadOf([]));
  store.locale.set("en");
  store.routeTarget.set("cloud");
  const words = (i: number) => `fact${i} alpha${i} beta${i}`;
  store.memories.set(
    Array.from({ length: 120 }, (_, i) => ({ id: `m${i}`, content: words(i), enabled: true, createdAt: i })),
  );
  const notices: string[] = [];
  const turns = controllerFor(store, { showNotice: (m) => void notices.push(m) });
  await turns.sendPrompt("记住：我对花生过敏", undefined, []);
  expect(store.memories()[0].content).toContain("花生过敏");
  expect(store.memories().length).toBe(120);
  expect(notices.some((n) => n.includes(words(119)))).toBe(true);
});

test("a corrected fact is saved next to the old one, and one switched off is used again", () => {
  const item = (id: string, content: string, enabled = true) => ({ id, content, enabled, createdAt: 1 });
  const old = item("old", "the staging server is at port 8080");
  const corrected = item("new", "the staging server is at port 9090");
  expect(rememberFact([old], corrected).memories).toEqual([corrected, old]);
  expect(rememberFact([item("off", "I like tea", false)], item("again", "i like tea")).memories).toEqual([
    item("off", "I like tea"),
  ]);
});

test("what is only gathered from a conversation never pushes a memory out", () => {
  const item = (id: string, content = `${id} x${id} y${id}`) => ({ id, content, enabled: true, createdAt: 1 });
  const full = Array.from({ length: 120 }, (_, i) => item(`m${i}`));
  expect(addGathered(full, [item("new")]).map((m) => m.id)).toEqual(full.map((m) => m.id));
  expect(addGathered(full.slice(1), [item("new"), item("more")]).map((m) => m.id)).toEqual([
    "new",
    ...full.slice(1).map((m) => m.id),
  ]);
});

test("how full a conversation is goes by the model that answers", () => {
  const store = offlineStore(threadOf([user("u1", "word ".repeat(24_000))]));
  store.routeTarget.set("local");
  expect(store.contextPercent()).toBeGreaterThan(60);
  store.routeTarget.set("cloud");
  expect(store.contextPercent()).toBeLessThan(30);
  expect(store.contextOccupancyLabel()).toContain("/ 128K");
  // A CLI and a paired computer shorten their conversations themselves
  store.cloudConfig.set({ baseUrl: "cli://claude", model: "opus", apiKey: "" });
  expect([store.contextPercent(), store.contextOccupancyLabel()]).toEqual([0, ""]);
});

/** Sends a picture to a running local model and tells what was asked of it and shown. */
async function sendPicture(setUp: (store: AppStore) => void) {
  const store = offlineStore(threadOf([]));
  store.locale.set("en");
  store.routeTarget.set("local");
  store.runningModelId.set("qwen3.5-9b");
  setUp(store);
  const original = globalThis.fetch;
  let questions = 0;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") questions++;
    return Response.json({ status: "ok", data: [{ id: "qwen3.5-9b" }] });
  }) as typeof fetch;
  const notices: string[] = [];
  const image = { id: "i1", name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
  try {
    store.draft.set("What is this?");
    store.pendingImages.set([image]);
    await controllerFor(store, { showNotice: (msg) => void notices.push(msg) }).sendPrompt();
  } finally {
    globalThis.fetch = original;
  }
  return { store, notices, questions };
}

const DOWNLOADED = { modelPath: "/m/model.gguf" };
const SEEING = { ...DOWNLOADED, mmprojPath: "/m/mmproj.gguf" };

test("a picture no downloaded model can look at stays in the composer, and the reason is said", async () => {
  const { store, notices, questions } = await sendPicture((s) => {
    s.autoRoute.set(true);
    // Its name says it could see, but its vision file is not there
    s.cachedModels.set({ "qwen3.5-9b": DOWNLOADED, "gemma4-e4b": DOWNLOADED });
  });
  expect(questions).toBe(0);
  expect(notices).toEqual([tr("en", "notices.noModelSees", { model: "Qwen3.5-9B" })]);
  expect(store.draft()).toBe("What is this?");
  expect(store.pendingImages().length).toBe(1);
});

test("the model that could look at the picture is named when Stoa may not switch to it", async () => {
  const { notices, questions } = await sendPicture((s) =>
    s.cachedModels.set({ "qwen3.5-9b": DOWNLOADED, "gemma4-e4b": SEEING }),
  );
  expect(questions).toBe(0);
  expect(notices).toEqual([tr("en", "notices.otherModelSees", { model: "Qwen3.5-9B", other: "Gemma4-E4B" })]);
});

test("a picture goes to a model with a vision file, and to a server only its owner knows", async () => {
  const seeing = await sendPicture((s) => s.cachedModels.set({ "qwen3.5-9b": SEEING }));
  expect(seeing.questions).toBeGreaterThan(0);
  const own = await sendPicture((s) => s.runningModelId.set(null));
  expect(own.questions).toBeGreaterThan(0);
});
