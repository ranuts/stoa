import { afterEach, expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { SLASH_COMMANDS } from "./commands";
import { dispatchSlashCommand, type SlashActionContext } from "./controllers/slash-actions";
import { deleteSessionsWithUndo, finishPendingDeletes, offerUndo } from "./controllers/session-actions";
import { createTurnController } from "./controllers/turn-controller";
import {
  createAppStore,
  hydrateAppStore,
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
  let undo = () => undefined as void;
  const sent: string[] = [];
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
    offerUndo: (_text, bringBack) => {
      undo = bringBack;
    },
  };
  dispatchSlashCommand(clear, "", ctx);
  expect(store.sessions().map((s) => s.messages.length)).toEqual([0, 1]);
  expect(store.draft()).toBe("half-written");

  const later = { id: "later", role: "user" as const, content: "later" };
  ctx.updateSession(target.id, (s) => ({ ...s, messages: [later] }));
  undo();
  expect(store.sessions()[0].messages.map((m) => m.content)).toEqual(["target", "later"]);

  // Typed while a reply is written, it waits for the end of that reply
  store.runningIds.set([target.id]);
  dispatchSlashCommand(clear, "", { ...ctx, fromComposer: true, sendPrompt: (text) => void sent.push(text) });
  expect([sent, store.sessions()[0].messages.length]).toEqual([["/clear"], 2]);
  store.runningIds.set([]);

  // Its messages are still only on disk
  ctx.updateSession(open.id, (s) => ({ ...s, messagesLoaded: false }));
  dispatchSlashCommand(clear, "", { ...ctx, sessionId: open.id });
  expect(store.sessions()[1].messages.length).toBe(1);
});

test("a new offer to undo also brings back what the one before it would have", async () => {
  const store = createAppStore(true);
  const [a, b] = [withMessage("a"), withMessage("b")];
  store.sessions.set([a, b]);
  offerUndo(store, "Deleted a.", deleteSessionsWithUndo(store, [a.id]));
  store.sessions.update((l) => l.map((s) => ({ ...s, messages: [] })));
  offerUndo(store, "Cleared b.", () => store.sessions.update((l) => l.map((s) => (s.id === b.id ? b : s))));
  expect(store.undoOffer()?.text).toBe("Cleared b. Deleted a.");
  store.undoOffer()?.undo();
  expect(store.sessions().map((s) => [s.id, s.messages.length])).toEqual([[a.id, 1], [b.id, 1]]);
  expect(store.undoOffer()).toBe(null);
  await finishPendingDeletes();
});

test("unpairing leaves none of the desktop's threads and brings this phone's own back", () => {
  const store = createAppStore(true);
  const own = withMessage("own");
  const desktopThread = withMessage("desktop");
  store.sessions.set([own]);
  store.activeSessionId.set(own.id);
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
function desk(startModel: () => Promise<string | null> = async () => null, isPhone = false) {
  const store = createAppStore(isPhone);
  const [a, b] = [makeSession("A"), makeSession("B")];
  store.sessions.set([a, b]);
  store.activeSessionId.set(a.id);
  store.routeTarget.set("cloud");
  store.webSearchEnabled.set(false);
  store.cloudConfig.set({ baseUrl: "https://fake.test/v1", apiKey: "k", model: "fake" });
  const sent: Sent[] = [];
  const commands: string[] = [];
  const alerts: string[] = [];
  const answers: Array<(r: Reply) => void> = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const count = sent.push((JSON.parse(String(init?.body)) as { messages: Sent }).messages);
    const reply = await new Promise<Reply>((resolve, reject) => {
      answers[count - 1] = resolve;
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const delta = reply.steps
      ? {
          content: reply.text,
          tool_calls: Array.from({ length: reply.steps }, (_, index) => ({
            index,
            id: `call_${count}_${index}`,
            function: { name: "calculate", arguments: `{"expression":"${count}+${index}"}` },
          })),
        }
      : { content: reply.text };
    const finish_reason = reply.steps ? "tool_calls" : "stop";
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const turns = createTurnController({
    desktop: !isPhone,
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
    /** Answers one of the requests, counted from 1, once it has arrived. */
    reply: async (count: number, r: Reply) => {
      await until(() => sent.length >= count);
      answers[count - 1](r);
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
    if (isStopped) d.turns.abortTurn(d.a);
    else await d.reply(1, { text: "Hi" });
    await d.reply(2, { text: "Sure" });
    await d.until(() => !d.store.isGenerating());
    expect(d.texts(d.a).slice(2)).toEqual(["One more thing", "Sure"]);
    expect(d.sent.length).toBe(2);
  }
});

test("commands and pictures wait for the reply of their thread, and another thread does not", async () => {
  const d = desk();
  void type(d.store, d.turns, "Work");
  await d.until(() => d.sent.length === 1);
  void d.turns.sendPrompt("For the other", d.b, []);
  await d.until(() => d.sent.length === 2);
  expect([...d.store.runningIds()]).toEqual([d.a, d.b]);
  await type(d.store, d.turns, "/clear");
  await type(d.store, d.turns, "After the command");
  expect(d.store.queued().map((q) => q.supplement)).toEqual([false, false]);
  await d.reply(2, { text: "Other done" });
  await d.until(() => d.store.runningIds().length === 1);
  expect(d.texts(d.b)).toEqual(["For the other", "Other done"]);
  expect(d.commands).toEqual([]);
  await d.reply(1, { steps: 1 });
  await d.reply(3, { text: "Done" });
  await d.reply(4, { text: "Last" });
  await d.until(() => !d.store.isGenerating());
  expect(d.commands).toEqual(["/clear"]);
  expect(d.sent[2].some((m) => m.content === "/clear")).toBe(false);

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
  let fail: (() => void) | undefined;
  globalThis.fetch = (() =>
    new Promise((_resolve, reject) => {
      fail = () => reject(new Error("offline"));
    })) as typeof fetch;
  const turn = type(d.store, d.turns, "from A");
  await d.until(() => fail !== undefined);
  expect([...d.store.startingIds()]).toEqual([d.a]);
  d.store.draft.set("typed while waiting");
  d.store.activeSessionId.set(d.b);
  fail?.();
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
  d.turns.abortTurn(d.a);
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

/** What happens once the first news of a computer arrives. */
function pair(store: AppStore, theirs: Session) {
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://127.0.0.1:9", token: "t", e2eeKey: "A".repeat(43) }]);
  store.activeRemoteDeviceId.set("d");
  store.runningIds.set([theirs.id]);
  store.queued.set([{ id: "theirs", sessionId: theirs.id, text: "their next", supplement: false }]);
  mirrorRemoteSessions(store, [theirs], theirs.id);
}

function unpair(store: AppStore) {
  store.remoteDevices.set([]);
  restoreLocalSessions(store);
}

test("a reply of the phone's own, and what waits behind it, survive pairing with a computer", async () => {
  const d = desk(undefined, true);
  void type(d.store, d.turns, "Hello");
  await d.until(() => d.sent.length === 1);
  void d.turns.sendPrompt("And then", d.b, []);
  await d.until(() => d.sent.length === 2);
  await d.turns.sendPrompt("And last", d.a, []);
  const theirs = withMessage("theirs");
  pair(d.store, theirs);
  await d.reply(1, { text: "Hi" });
  await d.until(() => d.sent.length === 3);
  // The phone answers what was sent to it, and shows only the computer's work meanwhile
  expect(d.sent[1].at(-1)?.content.startsWith("And then")).toBe(true);
  expect([...d.store.runningIds()]).toEqual([theirs.id]);
  expect(d.store.queued().map((q) => q.id)).toEqual(["theirs"]);
  expect(d.texts(theirs.id)).toEqual(["theirs"]);
  // Closing the app now keeps both
  const saved = snapshotAppStore(d.store, d.turns.waitingEntries()).sessions;
  expect(saved.find((s) => s.id === d.a)?.messages.map((m) => m.content)).toEqual(["Hello", "Hi", "And last", ""]);
  expect(saved.find((s) => s.id === d.b)?.messages[1].interrupted).toBe(true);

  unpair(d.store);
  expect([...d.store.runningIds()]).toEqual([d.b, d.a]);
  await d.reply(2, { text: "Then this" });
  await d.reply(3, { text: "Bye" });
  await d.until(() => !d.store.isGenerating());
  expect(d.texts(d.a)).toEqual(["Hello", "Hi", "And last", "Bye"]);
  expect(d.texts(d.b)).toEqual(["And then", "Then this"]);
  expect(d.store.queued()).toEqual([]);
});

test("a thread both have is only changed on the phone by the phone's own reply", async () => {
  const d = desk(undefined, true);
  void type(d.store, d.turns, "Hello");
  await d.until(() => d.sent.length === 1);
  pair(d.store, { ...withMessage("theirs"), id: d.a });
  await d.reply(1, { text: "Hi" });
  await d.until(() => d.store.ownWork().runningIds.length === 0);
  expect(d.texts(d.a)).toEqual(["theirs"]);
  unpair(d.store);
  expect(d.texts(d.a)).toEqual(["Hello", "Hi"]);
});

test("what is sent while the app starts is shown as waiting and answered with the saved settings", async () => {
  const d = desk();
  d.store.isLaunching.set(true);
  d.store.cloudConfig.set({ baseUrl: "https://default.test/v1", apiKey: "", model: "default" });
  await type(d.store, d.turns, "Early");
  await type(d.store, d.turns, "Early too");
  expect(d.store.queued().map((q) => q.text)).toEqual(["Early", "Early too"]);
  expect([d.sent.length, d.store.draft()]).toEqual([0, ""]);

  const saved = createAppStore(false);
  const old = withMessage("old");
  saved.sessions.set([old]);
  saved.activeSessionId.set(old.id);
  saved.routeTarget.set("cloud");
  saved.webSearchEnabled.set(false);
  saved.cloudConfig.set({ baseUrl: "https://fake.test/v1", apiKey: "", model: "saved" });
  hydrateAppStore(d.store, snapshotAppStore(saved), () => undefined);
  expect(d.store.sessions().map((s) => s.id)).toEqual([d.a, old.id]);
  expect(d.store.activeSessionId()).toBe(d.a);
  d.store.cloudConfig.update((c) => ({ ...c, apiKey: "k" }));
  d.store.isLaunching.set(false);
  void d.turns.startWaiting();
  await d.reply(1, { text: "One" });
  await d.reply(2, { text: "Two" });
  await d.until(() => !d.store.isGenerating());
  expect(d.texts(d.a)).toEqual(["Early", "One", "Early too", "Two"]);
  expect(d.store.activeSession().messages[1].modelName).toContain("saved");
});

test("what is sent while a paired phone starts goes to the computer, and stays in view until it is listed", async () => {
  const d = desk(undefined, true);
  d.store.isLaunching.set(true);
  await type(d.store, d.turns, "Early");
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(JSON.stringify({ ok: true }), { status: 202 });
  }) as typeof fetch;
  d.store.remoteDevices.set([
    { id: "d", name: "Mac", url: "http://127.0.0.1:9", token: "t", e2eeKey: "A".repeat(43) },
  ]);
  d.store.activeRemoteDeviceId.set("d");
  d.store.isLaunching.set(false);
  const sending = d.turns.startWaiting();
  await new Promise((r) => setTimeout(r, 150));
  // Until the computer answers it waits in view; the threads of the computer may come first
  expect(asked.length).toBe(0);
  expect(d.store.queued().map((q) => q.text)).toEqual(["Early"]);
  mirrorRemoteSessions(d.store, [withMessage("theirs")], "");
  d.store.remoteConnected.set(true);
  await sending;
  expect(asked.length).toBe(1);
  expect(asked[0].startsWith("http://127.0.0.1:9/")).toBe(true);
  expect(d.store.queued()).toEqual([]);
  mirrorRemoteSessions(d.store, [withMessage("theirs")], "");
  expect(d.texts(d.a)).toEqual(["Early"]);
});

test("what is sent while a paired phone starts returns to the composer when the computer does not take it", async () => {
  const d = desk(undefined, true);
  d.store.isLaunching.set(true);
  await type(d.store, d.turns, "Early");
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  d.store.remoteDevices.set([
    { id: "d", name: "Mac", url: "http://127.0.0.1:9", token: "t", e2eeKey: "A".repeat(43) },
  ]);
  d.store.activeRemoteDeviceId.set("d");
  d.store.remoteConnected.set(true);
  d.store.isLaunching.set(false);
  await d.turns.startWaiting();
  expect(d.texts(d.a)).toEqual([]);
  expect(d.store.draft.of(d.a)).toBe("Early");
  expect(d.store.queued()).toEqual([]);
});

test("messages held for a computer keep their threads and their order", async () => {
  const d = desk(undefined, true);
  d.store.isLaunching.set(true);
  await type(d.store, d.turns, "First");
  await type(d.store, d.turns, "Second");
  d.store.activeSessionId.set(d.b);
  await type(d.store, d.turns, "Other");
  // The computer's list can come before the keys are read
  mirrorRemoteSessions(d.store, [withMessage("theirs")], "");
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  d.store.remoteDevices.set([
    { id: "d", name: "Mac", url: "http://127.0.0.1:9", token: "t", e2eeKey: "A".repeat(43) },
  ]);
  d.store.activeRemoteDeviceId.set("d");
  d.store.isLaunching.set(false);
  const waiting = d.turns.startWaiting();
  d.store.activeSessionId.set(d.a);
  await type(d.store, d.turns, "Third");
  d.store.remoteConnected.set(true);
  await waiting;
  expect(d.store.draft.of(d.a)).toBe("First\nSecond\nThird");
  expect(d.store.draft.of(d.b)).toBe("Other");
  expect(d.store.sessions().find((s) => s.title === "theirs")?.messages.length).toBe(1);
});
