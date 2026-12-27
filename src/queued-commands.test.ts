import { afterEach, expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { SLASH_COMMANDS } from "./commands";
import { dispatchSlashCommand, type SlashActionContext } from "./controllers/slash-actions";
import { deleteSessionsWithUndo, finishPendingDeletes } from "./controllers/session-actions";
import { createTurnController } from "./controllers/turn-controller";
import {
  createAppStore,
  makeSession,
  mirrorRemoteSessions,
  restoreLocalSessions,
  snapshotAppStore,
  type AppStore,
} from "./store/useAppStore";
import { forkSessionAtMessage } from "./session-utils";
import type { Session } from "./types";

const withMessage = (title: string): Session => ({
  ...makeSession(title),
  messages: [{ id: `m-${title}`, role: "user", content: title }],
});

test("a queued /clear empties its own thread and leaves the composer alone", () => {
  const store = createAppStore(true);
  const target = withMessage("target");
  const open = withMessage("open");
  store.sessions.set([target, open]);
  store.activeSessionId.set(open.id);
  store.draft.set("half-written");
  const clear = SLASH_COMMANDS.find((c) => c.id === "clear");
  if (!clear) throw new Error("no /clear command");
  const ctx: SlashActionContext = {
    store,
    sessionId: target.id,
    workspaceDir: "",
    fromComposer: false,
    updateSession: (id, fn) => store.sessions.update((l) => l.map((s) => (s.id === id ? fn(s) : s))),
    sendPrompt: () => undefined,
    openDrawer: () => undefined,
    exportSession: () => undefined,
    stopEngine: () => undefined,
    showNotice: () => undefined,
  };
  dispatchSlashCommand(clear, "", ctx);
  expect(store.sessions().map((s) => s.messages.length)).toEqual([0, 1]);
  expect(store.draft()).toBe("half-written");
});

test("unpairing leaves none of the desktop's threads, not even ones an older version saved", () => {
  const store = createAppStore(true);
  const own = withMessage("own");
  const desktopThread = withMessage("desktop");
  store.sessions.set([desktopThread, own]);
  store.activeSessionId.set(desktopThread.id);
  mirrorRemoteSessions(store, [desktopThread], desktopThread.id);
  restoreLocalSessions(store);
  expect(store.sessions().map((s) => s.id)).toEqual([own.id]);
  expect(store.activeSessionId()).toBe(own.id);
});

test("a thread the phone continued after a backup restore survives pairing", () => {
  const store = createAppStore(true);
  const shared = withMessage("shared");
  const continued: Session = {
    ...shared,
    messages: [...shared.messages, { id: "phone-only", role: "user", content: "later" }],
  };
  store.sessions.set([continued]);
  store.activeSessionId.set(continued.id);
  mirrorRemoteSessions(store, [shared], shared.id);
  restoreLocalSessions(store);
  expect(store.sessions()[0].messages.length).toBe(2);
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Reply = { text?: string; steps?: number };
type Sent = Array<{ role: string; content: string }>;

/** A desktop with two threads and a model that waits for `reply` before each answer. */
function desk(startModel: () => Promise<string | null> = async () => null) {
  const store = createAppStore(false);
  const [a, b] = [makeSession("A"), makeSession("B")];
  store.sessions.set([a, b]);
  store.activeSessionId.set(a.id);
  store.routeTarget.set("cloud");
  store.webSearchEnabled.set(false);
  store.cloudConfig.set({ baseUrl: "https://fake.test/v1", apiKey: "k", model: "fake" });
  const sent: Sent[] = [];
  const commands: string[] = [];
  const alerts: string[] = [];
  let answer: (r: Reply) => void = () => undefined;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push((JSON.parse(String(init?.body)) as { messages: Sent }).messages);
    const reply = await new Promise<Reply>((resolve, reject) => {
      answer = resolve;
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const delta = reply.steps
      ? {
          content: reply.text,
          tool_calls: Array.from({ length: reply.steps }, (_, index) => ({
            index,
            id: `call_${sent.length}_${index}`,
            function: { name: "calculate", arguments: `{"expression":"${sent.length}+${index}"}` },
          })),
        }
      : { content: reply.text };
    const finish_reason = reply.steps ? "tool_calls" : "stop";
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const turns = createTurnController({
    desktop: true,
    store,
    updateSession: (id, fn) =>
      store.sessions.update((list) => list.map((s) => (s.id === id ? fn(s) : s))),
    openDrawer: () => undefined,
    showNotice: () => undefined,
    executeSlashCommand: (cmd) => void commands.push(cmd.command),
    requestToolApproval: async () => ({ decision: "allow-once" }),
    requestAskUser: async () => "",
    requestWebSetup: async () => "local-only",
    onToggleChromeMcp: async () => undefined,
    onRefreshModelsAndGgufs: async () => undefined,
    onStartModel: startModel,
    onNotifyIfBackground: (title) => void alerts.push(title),
    onActivity: () => undefined,
    consumeIdleUnloadedModelId: () => null,
    cancelPendingPrompts: () => undefined,
  });
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(done()).toBe(true);
  };
  return {
    store, turns, sent, commands, alerts, a: a.id, b: b.id, until,
    /** Answers the request being waited for once `count` of them have arrived. */
    reply: async (count: number, r: Reply) => {
      await until(() => sent.length === count);
      answer(r);
    },
    texts: (id: string) =>
      store.sessions().find((s) => s.id === id)?.messages.map((m) => m.content) ?? [],
  };
}

const type = (store: AppStore, turns: ReturnType<typeof createTurnController>, text: string) => {
  store.draft.set(text);
  return turns.sendPrompt();
};

test("a message sent while it works is read at the next step, once, and is kept with that reply", async () => {
  const d = desk();
  const turn = type(d.store, d.turns, "Plan a trip");
  await d.until(() => d.sent.length === 1);
  await type(d.store, d.turns, "Only by train");
  expect(d.store.queued().map((q) => [q.text, q.supplement])).toEqual([["Only by train", true]]);
  await d.reply(1, { steps: 1 });
  await d.until(() => d.sent.length === 2);
  expect(d.sent[1].at(-1)).toEqual({ role: "user", content: "Only by train" });
  expect(d.store.queued()).toEqual([]);
  // Quitting now must neither lose it nor list it as unsent
  const saved = JSON.stringify(snapshotAppStore(d.store, d.turns.waitingEntries()).sessions);
  expect(saved.split("Only by train").length - 1).toBe(1);
  await d.reply(2, { text: "By train then" });
  await turn;
  expect(d.texts(d.a)).toEqual(["Plan a trip", "By train then"]);
  expect(d.sent.length).toBe(2);

  const again = d.turns.handleRegenerate(d.store.activeSession().messages[1].id);
  await d.reply(3, { text: "Second try" });
  await again;
  expect(d.sent[2].at(-1)?.content.startsWith("Plan a trip\n\nOnly by train")).toBe(true);
  const redone = d.store.activeSession().messages[1];
  expect(redone.supplements?.map((s) => s.text)).toEqual(["Only by train"]);
  d.turns.handleSwitchVersion(redone.id, 0);
  expect(d.store.activeSession().messages[1].supplements?.map((s) => s.text)).toEqual(["Only by train"]);
});

test("a message the reply ended without reading is sent next, also after a stop", async () => {
  for (const isStopped of [false, true]) {
    const d = desk();
    void type(d.store, d.turns, "Hello");
    await d.until(() => d.sent.length === 1);
    await type(d.store, d.turns, "One more thing");
    const saved = snapshotAppStore(d.store, d.turns.waitingEntries()).sessions[0].messages;
    expect(saved.filter((m) => m.content === "One more thing").length).toBe(1);
    if (isStopped) d.turns.abortActiveTurn();
    else await d.reply(1, { text: "Hi" });
    await d.reply(2, { text: "Sure" });
    await d.until(() => !d.store.isGenerating());
    expect(d.texts(d.a).slice(2)).toEqual(["One more thing", "Sure"]);
    expect(d.sent.length).toBe(2);
  }
});

test("commands, pictures and messages for another thread wait for the reply to end", async () => {
  const d = desk();
  void type(d.store, d.turns, "Work");
  await d.until(() => d.sent.length === 1);
  await d.turns.sendPrompt("For the other", d.b, []);
  await type(d.store, d.turns, "/clear");
  await type(d.store, d.turns, "After the command");
  expect(d.store.queued().map((q) => q.supplement)).toEqual([false, false, false]);
  await d.reply(1, { steps: 1 });
  await d.reply(2, { text: "Done" });
  await d.reply(3, { text: "Other done" });
  await d.reply(4, { text: "Last" });
  await d.until(() => !d.store.isGenerating());
  expect(d.commands).toEqual(["/clear"]);
  expect(d.sent[1].some((m) => m.content === "/clear")).toBe(false);
  expect(d.texts(d.b)).toEqual(["For the other", "Other done"]);

  void type(d.store, d.turns, "Again");
  await d.until(() => d.sent.length === 5);
  d.store.pendingImages.set([{ id: "i", name: "i.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }]);
  await type(d.store, d.turns, "See this");
  expect(d.store.queued().map((q) => q.supplement)).toEqual([false]);
});

test("a waiting message can go back into the composer of its thread, or away", async () => {
  const d = desk();
  void type(d.store, d.turns, "Work");
  await d.until(() => d.sent.length === 1);
  await type(d.store, d.turns, "first");
  await type(d.store, d.turns, "second");
  const [first, second] = d.store.queued();
  d.store.draft.set("typed since");
  d.store.activeSessionId.set(d.b);
  d.turns.editQueued(first.id);
  expect(d.store.draft()).toBe("");
  expect(d.store.draft.of(d.a)).toBe("first\ntyped since");
  d.turns.removeQueued(second.id);
  await d.reply(1, { text: "Done" });
  await d.until(() => !d.store.isGenerating());
  expect(d.texts(d.a)).toEqual(["Work", "Done"]);
  expect(d.sent.length).toBe(1);
});

test("what is typed and attached stays with its thread", async () => {
  const d = desk();
  const image = { id: "i", name: "i.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
  d.store.draft.set("for A");
  d.store.pendingImages.set([image]);
  d.store.attachedDocs.set([{ id: "d", name: "d.md", text: "x", chars: 1 }]);
  d.store.activeSessionId.set(d.b);
  expect([d.store.draft(), d.store.pendingImages().length, d.store.attachedDocs().length]).toEqual(["", 0, 0]);
  d.store.draft.set("for B");
  d.store.activeSessionId.set(d.a);
  expect([d.store.draft(), d.store.pendingImages().length, d.store.attachedDocs().length]).toEqual(["for A", 1, 1]);
});

test("a request that cannot start returns to the thread it was typed in", async () => {
  const d = desk();
  d.store.routeTarget.set("local");
  let fail: () => void = () => undefined;
  globalThis.fetch = (() =>
    new Promise((_resolve, reject) => {
      fail = () => reject(new Error("offline"));
    })) as typeof fetch;
  const turn = type(d.store, d.turns, "from A");
  await d.until(() => d.store.startingSessionId() === d.a);
  d.store.draft.set("typed while waiting");
  d.store.activeSessionId.set(d.b);
  fail();
  await turn;
  expect(d.store.draft()).toBe("");
  expect(d.store.draft.of(d.a)).toBe("from A\ntyped while waiting");
  expect(d.texts(d.a)).toEqual([]);
});

test("deleting a thread forgets what was typed in it", async () => {
  const d = desk();
  d.store.draft.set("secret");
  d.store.pendingImages.set([{ id: "i", name: "i.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }]);
  deleteSessionsWithUndo(d.store, [d.a]);
  expect(d.store.draft.of(d.a)).toBe("secret");
  await finishPendingDeletes();
  expect(d.store.draft.of(d.a)).toBe("");
  expect(d.store.pendingImages.of(d.a)).toEqual([]);
});

test("every waiting message is listed and can be sent, edited or taken away where it was written", async () => {
  const app = await open("./queue-bar.fixture.tsx", { platform: "macos" });
  const count = (text: string) => app.texts().filter((t) => t === text).length;
  expect(app.texts()).toContain("read me soon");
  expect(app.texts()).toContain("read me later");
  expect([count(en.queue.willRead), count(en.queue.waits), count(en.queue.sendNow)]).toEqual([1, 1, 1]);
  await app.press(en.queue.sendNow);
  expect(app.texts()).toContain("did send");
  await app.press(`${en.queue.edit} >> nth=0`);
  expect(app.texts()).toContain("did edit one");
  await app.press(`${en.queue.remove} >> nth=0`);
  expect(app.texts()).not.toContain("read me soon");
  await app.press("look on");
  expect(app.texts()).toContain("read me later");
  expect(count(en.queue.sendNow)).toBe(0);
  await expect(app.press(en.queue.remove)).rejects.toThrow();
});

test("two messages read at one step reach the model as one", async () => {
  const d = desk();
  const turn = type(d.store, d.turns, "Plan a trip");
  await d.until(() => d.sent.length === 1);
  await type(d.store, d.turns, "Only by train");
  await type(d.store, d.turns, "In May");
  await d.reply(1, { steps: 1 });
  await d.until(() => d.sent.length === 2);
  expect(d.sent[1].at(-1)).toEqual({ role: "user", content: "Only by train\n\nIn May" });
  await d.reply(2, { text: "Done" });
  await turn;
});

test("a message about a file attached while it works waits for a reply that knows the file", async () => {
  const d = desk();
  const turn = type(d.store, d.turns, "Plan a trip");
  await d.until(() => d.sent.length === 1);
  d.store.attachedDocs.set([{ id: "d", name: "d.md", text: "x", chars: 1 }]);
  await type(d.store, d.turns, "Use the file");
  expect(d.store.queued().map((q) => q.supplement)).toEqual([false]);
  await d.reply(1, { text: "ok" });
  await d.reply(2, { text: "read" });
  await turn;
  await d.until(() => !d.store.isGenerating());
});

test("a reply the user stopped is not announced as finished", async () => {
  const d = desk();
  const stopped = type(d.store, d.turns, "One");
  await d.reply(1, { steps: 1, text: "Looking" });
  await d.until(() => d.sent.length === 2);
  d.turns.abortActiveTurn();
  await stopped;
  expect(d.alerts).toEqual([]);
  const finished = type(d.store, d.turns, "Two");
  await d.reply(3, { text: "ok" });
  await finished;
  expect(d.alerts.length).toBe(1);
});

test("a request is given back when starting throws or its thread is deleted meanwhile", async () => {
  let start: () => null = () => null;
  const d = desk(async () => start());
  d.store.routeTarget.set("local");
  d.store.cachedModels.set(Object.fromEntries(d.store.allModels().map((m) => [m.id, { modelPath: "/tmp/model.gguf" }])));
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  start = () => {
    throw new Error("cannot start");
  };
  await type(d.store, d.turns, "first");
  expect(d.store.draft()).toBe("first");
  start = () => {
    d.store.sessions.update((l) => l.filter((s) => s.id !== d.a));
    return null;
  };
  await type(d.store, d.turns, "second");
  expect(d.store.draft.of(d.a)).toBe("second");
});

test("editing a request brings along what was added to it", () => {
  const session: Session = {
    ...makeSession("A"),
    messages: [
      { id: "u", role: "user", content: "Plan a trip" },
      { id: "r", role: "assistant", content: "ok", supplements: [{ id: "s", text: "Only by train" }] },
    ],
  };
  expect(forkSessionAtMessage(session, "u", "new")?.draftText).toBe("Plan a trip\n\nOnly by train");
});
