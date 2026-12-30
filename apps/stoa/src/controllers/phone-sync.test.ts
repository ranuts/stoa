import { afterEach, beforeEach, expect, test } from "nsh/test";
import { type RemoteDesktopSnapshot, sessionPartsSince } from "@stoa/core/protocol";
import en from "../../locales/en.json";
import { decryptE2eeJson, encryptE2eeJson, generateE2eeKey } from "../e2ee";
import { appNotifications } from "../notifications";
import { UnconfirmedError, askComputer } from "../remote-client";
import { createAppStore } from "../store/useAppStore";
import { createComputerRequests } from "./computer-requests";
import { registerPhoneSync } from "./phone-sync";
import { leaveComputer } from "./remote-bridge";

const e2eeKey = generateE2eeKey();
type Command = { type: string; resend?: boolean; sessions?: boolean };

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  constructor() {
    super();
    FakeSocket.all.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    }, 5);
  }
  send(message: string) {
    this.sent.push(message);
  }
  close() {
    this.readyState = 2;
  }
  say(message: object) {
    this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(message) }));
  }
  drop() {
    this.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
  }
  async commands(): Promise<Command[]> {
    const envelopes = this.sent.filter((m) => m !== "ping").map((m) => JSON.parse(m) as { iv: string; ct: string });
    const opened = await Promise.all(envelopes.map((e) => decryptE2eeJson<Command>(e, e2eeKey, "command")));
    return opened.flatMap((c) => c ?? []);
  }
}

const globals = globalThis as { WebSocket?: unknown };
const real = { WebSocket: globals.WebSocket, fetch: globalThis.fetch };
let store = createAppStore(true);
let notices: Array<{ text: string; isFailure?: boolean }> = [];
let run = 0;
let isOnScreen = true;
beforeEach(() => {
  FakeSocket.all = [];
  notices = [];
  isOnScreen = true;
  globals.WebSocket = FakeSocket;
  store = createAppStore(true);
  run += 1;
});
afterEach(() => {
  store.remoteDevices.set([]);
  globals.WebSocket = real.WebSocket;
  globalThis.fetch = real.fetch;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (isDone: () => boolean) => {
  for (let i = 0; i < 400 && !isDone(); i++) await wait(10);
  expect(isDone()).toBe(true);
};
type Threads = NonNullable<RemoteDesktopSnapshot["sessions"]>;
const thread = (id: string, texts: string[], updatedAt = 1): Threads[number] => ({
  id,
  title: id,
  updatedAt,
  loaded: true,
  messages: texts.map((content, i) => ({ id: `${id}${i}`, role: i % 2 ? "assistant" : "user", content, modelName: "m" })),
});
const v1 = [thread("t", ["ask", "one"]), thread("u", ["other"])];
const v2 = [thread("t", ["ask", "one two"], 2), thread("u", ["other"])];

let clock = 1000;
const state = (rev: number, over: Partial<RemoteDesktopSnapshot>): RemoteDesktopSnapshot => ({
  sessionsRev: `run${run}-${rev}`,
  sentAt: (clock += 1),
  modelName: "m",
  workspaceDir: "",
  isGenerating: false,
  activeSessionId: "t",
  streamingOverlay: null,
  pendingApproval: null,
  ...over,
});
const partsFrom = (rev: number, before: Threads, now: Threads) => ({
  sessionParts: sessionPartsSince(`run${run}-${rev}`, before, now),
});

function follow(url = "https://relay.example.com/room/d1-00000000000000000000000000000001") {
  registerPhoneSync({
    store,
    showNotice: (text, isFailure) => void notices.push({ text, isFailure }),
    isShowingThread: () => isOnScreen,
  });
  store.remoteDevices.set([{ id: "d", name: "Mac", url, token: "tok_1234567890123456", e2eeKey }]);
  store.activeRemoteDeviceId.set("d");
}
const say = async (snapshot: RemoteDesktopSnapshot) => {
  const envelope = await encryptE2eeJson({ ...snapshot, _epoch: `epoch${run}` }, e2eeKey, "state");
  FakeSocket.all.at(-1)?.say({ type: "status", ok: true, state: envelope });
  await wait(40);
};
const shown = () => store.sessions().map((s) => `${s.id}: ${s.messages.map((m) => m.content).join(", ")}`);

test("a phone puts changed messages into the threads it has, and drops and reorders what the computer did", async () => {
  follow();
  await until(() => FakeSocket.all[0]?.readyState === 1);
  await say(state(1, { sessions: v1, hiddenThreads: 4 }));
  expect((await FakeSocket.all[0].commands()).map((c) => [c.type, c.sessions])).toEqual([["reads_parts", true]]);
  expect(store.remoteHiddenThreads()).toBe(4);
  await say(state(2, partsFrom(1, v1, v2)));
  expect(shown()).toEqual(["t: ask, one two", "u: other"]);
  const v3 = [thread("n", ["new"]), thread("u", ["other"]), { ...v2[0], updatedAt: 3, messages: v2[0].messages.slice(1) }];
  await say(state(3, partsFrom(2, v2, v3)));
  expect(shown()).toEqual(["n: new", "u: other", "t: one two"]);
  await say(state(4, partsFrom(3, v3, v3.slice(1))));
  expect(shown()).toEqual(["u: other", "t: one two"]);
  expect((await FakeSocket.all[0].commands()).length).toBe(1);
  store.remoteDevices.set([]);
});

test("a phone that missed a part keeps what it shows, asks once for all, and goes on from there", async () => {
  follow();
  await until(() => FakeSocket.all[0]?.readyState === 1);
  await say(state(1, { sessions: v1 }));
  const v3 = [thread("t", ["ask", "one two three"], 3), v1[1]];
  await say(state(3, partsFrom(2, v2, v3)));
  await say(state(3, {}));
  expect(shown()).toEqual(["t: ask, one", "u: other"]);
  expect((await FakeSocket.all[0].commands()).map((c) => c.resend === true)).toEqual([false, true]);
  await say(state(3, { sessions: v3 }));
  expect(shown()).toEqual(["t: ask, one two three", "u: other"]);
  const v4 = [thread("t", ["ask", "all of it"], 4), v1[1]];
  await say(state(4, partsFrom(3, v3, v4)));
  expect(shown()).toEqual(["t: ask, all of it", "u: other"]);
});

test("after a short break, the older state that the relay kept does not replace what is shown", async () => {
  follow();
  await until(() => FakeSocket.all[0]?.readyState === 1);
  const kept = state(1, { sessions: v1, runningIds: ["t"], isGenerating: true });
  await say(kept);
  await say(state(2, partsFrom(1, v1, v2)));
  FakeSocket.all[0].drop();
  await until(() => FakeSocket.all[1]?.readyState === 1);
  await say(kept);
  expect([shown()[0], store.remoteConnected(), store.runningIds().length]).toEqual(["t: ask, one two", true, 0]);
});

test("a phone that has just started takes no reply for finished that ended before the relay's old state was replaced", async () => {
  follow();
  await until(() => FakeSocket.all[0]?.readyState === 1);
  isOnScreen = false;
  const before = appNotifications().length;
  await say(state(1, { sessions: v2, runningIds: ["t"], isGenerating: true }));
  await say(state(2, { sessions: v2 }));
  expect(appNotifications().length).toBe(before);
  await say(state(2, { runningIds: ["t"], isGenerating: true }));
  await say(state(2, {}));
  expect(appNotifications().length).toBe(before + 1);
});

test("on Wi-Fi a phone that lacks the base of a part asks for all threads the next time", async () => {
  const asked: Array<{ has: string; state: string; reads: string }> = [];
  const v3 = [thread("t", ["ask", "three"], 3), v1[1]];
  const answers = [state(1, { sessions: v1 }), state(2, partsFrom(1, v1, v2)), state(9, partsFrom(8, v2, v3)), state(9, { sessions: v3 })];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    asked.push({
      has: headers.get("x-stoa-has") ?? "",
      state: headers.get("x-stoa-state") ?? "",
      reads: headers.get("x-stoa-reads") ?? "",
    });
    const answer = answers[Math.min(asked.length, answers.length) - 1];
    return Response.json({ ok: true, lanIp: null, version: `n${asked.length}`, state: await encryptE2eeJson({ ...answer }, e2eeKey, "state") });
  }) as typeof fetch;
  follow("http://192.168.1.2:11435");
  await until(() => asked.length === 3);
  await until(() => shown()[0] === "t: ask, one two");
  await until(() => shown()[0] === "t: ask, three");
  expect(asked.slice(0, 4).map((a) => a.has.trim())).toEqual(["", `run${run}-1`, `run${run}-2`, ""]);
  expect(asked.slice(0, 4).map((a) => a.state)).toEqual(["", "n1", "n2", ""]);
  expect(asked[0].reads).toBe("session-parts");
});

test("when the connection breaks right after a commit was asked for, its refusal is still shown", async () => {
  follow();
  const computer = createComputerRequests({
    store,
    showNotice: (text, isFailure) => void notices.push({ text, isFailure }),
    onOpened: () => {},
    send: askComputer,
  });
  await until(() => FakeSocket.all[0]?.readyState === 1);
  await say(state(1, { sessions: v1 }));
  computer.ask("t1", { type: "commit_work", sessionId: "t", messageId: "t1", message: "fix", branch: "main", opensPr: false });
  await wait(30);
  FakeSocket.all[0].drop();
  await wait(30);
  expect(notices).toEqual([{ text: en.remoteProblem.notConfirmedYet, isFailure: undefined }]);
  // It can be asked again meanwhile
  expect([store.awaitedReports(), store.unconfirmedReports()]).toEqual([[], ["t1"]]);
  await until(() => FakeSocket.all[1]?.readyState === 1);
  await say(state(1, { sessions: v1, reports: [{ id: `r${run}`, about: "t1", text: "The hook said no", isFailure: true }] }));
  expect(notices.at(-1)).toEqual({ text: "The hook said no", isFailure: true });
  expect(store.unconfirmedReports()).toEqual([]);
});

test("a request that surely did not arrive is no longer awaited", async () => {
  follow();
  const computer = createComputerRequests({ store, showNotice: (text, isFailure) => void notices.push({ text, isFailure }), onOpened: () => {}, send: askComputer });
  await until(() => FakeSocket.all[0]?.readyState === 1);
  await say(state(1, { sessions: v1 }));
  const [sock] = FakeSocket.all;
  computer.ask("t", { type: "merge_copy", sessionId: "t" });
  await wait(30);
  sock.say({ type: "undelivered", id: (JSON.parse(sock.sent.at(-1) ?? "{}") as { iv: string }).iv });
  await wait(10);
  expect([notices, store.awaitedReports()]).toEqual([[{ text: en.remoteProblem.desktopOffline, isFailure: true }], []]);
});

test("a computer that was out of reach already cannot have got the request", async () => {
  follow();
  const computer = createComputerRequests({
    store,
    showNotice: (text, isFailure) => void notices.push({ text, isFailure }),
    onOpened: () => {},
    send: async () => {
      throw new UnconfirmedError("no answer");
    },
  });
  expect(store.remoteConnected()).toBe(false);
  computer.ask("t", { type: "merge_copy", sessionId: "t" });
  await wait(10);
  expect([notices, store.awaitedReports()]).toEqual([[{ text: "no answer", isFailure: true }], []]);
});

test("nothing is promised about a request to a computer that was left", async () => {
  follow();
  const computer = createComputerRequests({ store, showNotice: (text, isFailure) => void notices.push({ text, isFailure }), onOpened: () => {}, send: askComputer });
  await until(() => FakeSocket.all[0]?.readyState === 1);
  await say(state(1, { sessions: v1 }));
  computer.ask("t1", { type: "merge_copy", sessionId: "t" });
  await wait(30);
  leaveComputer(store);
  store.remoteDevices.set([]);
  store.activeRemoteDeviceId.set(null);
  await wait(60);
  expect([notices, store.unconfirmedReports()]).toEqual([[], []]);
});

test("trying again after a kept state does not announce a reply that ended long ago", async () => {
  follow();
  isOnScreen = false;
  await until(() => FakeSocket.all[0]?.readyState === 1);
  const before = appNotifications().length;
  const kept = state(1, { sessions: v2, runningIds: ["t"], isGenerating: true });
  await say(kept);
  store.remoteRetryNonce.update((n) => n + 1);
  await until(() => FakeSocket.all[1]?.readyState === 1);
  await say(state(2, { sessions: v2 }));
  expect(appNotifications().length).toBe(before);
});

test("a computer whose answer breaks off on the same Wi-Fi may still have got the command", async () => {
  globalThis.fetch = (async () => new Response("{", { status: 200 })) as unknown as typeof fetch;
  const cfg = { id: "d", name: "Mac", url: "http://192.168.1.2:11435", token: "tok_1234567890123456", e2eeKey };
  const failure = await askComputer(cfg, { type: "merge_copy", sessionId: "t" }).catch((err: unknown) => err);
  expect(failure instanceof UnconfirmedError).toBe(true);
});
