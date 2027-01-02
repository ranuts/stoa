import { afterEach, beforeEach, expect, test } from "nsh/test";
import en from "../locales/en.json";
import zh from "../locales/zh-CN.json";
import { decryptE2eeJson, encryptE2eeJson, generateE2eeKey } from "./e2ee";
import {
  connectRemoteDesktopWs,
  fetchRemoteDesktopStatus,
  fetchRemoteScreenFrame,
  type RemoteConnection,
  type RemoteDesktopConfig,
  confirmShownPrompts,
  sendRemotePrompt,
  sendRemoteScreenInput,
  setRemoteLocale,
} from "./remote-client";

const e2eeKey = generateE2eeKey();
const viaRelay: RemoteDesktopConfig = {
  id: "d",
  name: "Mac",
  url: "https://relay.example.com/room/d1-00000000000000000000000000000001",
  token: "tok_1234567890123456",
  e2eeKey,
};
const onWifi: RemoteDesktopConfig = { ...viaRelay, url: "http://192.168.1.2:11435" };

/** The relay's end of a phone's socket. A dead network neither answers nor reports that it closed. */
class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  static answers: (sock: FakeSocket, message: string) => void = () => {};
  static isRefusing = false;
  readyState = 0;
  sent: string[] = [];
  constructor() {
    super();
    FakeSocket.all.push(this);
    const { isRefusing } = FakeSocket;
    setTimeout(() => {
      this.readyState = isRefusing ? 3 : 1;
      this.dispatchEvent(new Event(isRefusing ? "error" : "open"));
    }, 5);
  }
  send(message: string) {
    this.sent.push(message);
    FakeSocket.answers(this, message);
  }
  close() {
    this.readyState = 2;
  }
  say(message: string) {
    this.dispatchEvent(Object.assign(new Event("message"), { data: message }));
  }
}

const realTimeout = globalThis.setTimeout;
const realInterval = globalThis.setInterval;
const globals = globalThis as { WebSocket?: unknown };
const real = { WebSocket: globals.WebSocket, fetch: globalThis.fetch };
let connection: RemoteConnection | null = null;
let requests: string[] = [];

beforeEach(() => {
  FakeSocket.all = [];
  FakeSocket.isRefusing = false;
  FakeSocket.answers = (sock, message) => {
    if (message === "ping") setTimeout(() => sock.say("pong"), 40);
  };
  requests = [];
  globals.WebSocket = FakeSocket;
  globalThis.fetch = (async (url: unknown) => {
    requests.push(String(url));
    return Response.json({ error: { code: "relay_secret" } }, { status: 403 });
  }) as typeof fetch;
});
afterEach(() => {
  setRemoteLocale("en");
  connection?.close();
  connection = null;
  globalThis.setTimeout = realTimeout;
  globalThis.setInterval = realInterval;
  globals.WebSocket = real.WebSocket;
  globalThis.fetch = real.fetch;
});

/** Lets the timers of a test and of the connection run this many times faster. */
function speedUp(factor: number) {
  globalThis.setTimeout = ((work: () => void, ms = 0) => realTimeout(work, ms / factor)) as typeof setTimeout;
  globalThis.setInterval = ((work: () => void, ms = 0) => realInterval(work, ms / factor)) as typeof setInterval;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failure = (work: Promise<unknown>) => work.then(() => "done", (err: Error) => err.message);

function connect() {
  const changes: boolean[] = [];
  const trips: number[] = [];
  connection = connectRemoteDesktopWs(viaRelay, {
    onStatus: () => {},
    onConnectionChange: (connected) => changes.push(connected),
    onRoundTrip: (ms) => trips.push(ms),
  });
  return { connection, changes, trips };
}

test("the round trip is measured without asking for the desktop's state", async () => {
  const { trips } = connect();
  await wait(150);
  expect(trips.length).toBe(1);
  expect(trips[0] >= 30 && trips[0] < 140).toBe(true);
  expect(requests).toEqual([]);
});

test("back in the foreground, a socket that died meanwhile is replaced within three seconds", async () => {
  const { connection, changes } = connect();
  await wait(100);
  const [dead] = FakeSocket.all;
  FakeSocket.answers = (sock, message) => {
    if (sock !== dead && message === "ping") setTimeout(() => sock.say("pong"), 40);
  };
  connection.check();
  await wait(2800);
  expect(changes).toEqual([true]);
  expect(FakeSocket.all.map((s) => s.readyState)).toEqual([2, 1]);
  void sendRemotePrompt(viaRelay, "hi").catch(() => undefined);
  await wait(50);
  expect(FakeSocket.all.map((s) => s.sent.filter((m) => m !== "ping").length)).toEqual([0, 1]);
});

test("back in the foreground, a socket that still answers is kept", async () => {
  const { connection, changes } = connect();
  await wait(100);
  connection.check();
  await wait(2700);
  expect(changes).toEqual([true]);
  expect(FakeSocket.all.length).toBe(1);
});

const status = JSON.stringify({ type: "status", ok: true, state: null });

test("on a slow network the first state may take longer than the answer to a ping", async () => {
  speedUp(20);
  FakeSocket.answers = (sock, message) => {
    if (message !== "ping") return;
    setTimeout(() => {
      if (sock.readyState !== FakeSocket.OPEN) return;
      sock.say(status);
      sock.say("pong");
    }, 15_000);
  };
  const { changes } = connect();
  await wait(28_000);
  expect(changes).toEqual([true]);
  expect(FakeSocket.all.length).toBe(1);
});

test("a slow socket that delivers after all is kept, and its replacement closed", async () => {
  speedUp(5);
  const { connection, changes } = connect();
  await wait(500);
  const [slow] = FakeSocket.all;
  FakeSocket.answers = (sock, message) => {
    if (message === "ping") setTimeout(() => sock.say("pong"), sock === slow ? 4000 : 9000);
  };
  connection.check();
  await wait(6000);
  expect(changes).toEqual([true]);
  expect(FakeSocket.all.map((s) => s.readyState)).toEqual([1, 2]);
});

test("without any answer the phone says that it is not connected, and goes on trying", async () => {
  speedUp(20);
  FakeSocket.answers = () => {};
  const { changes } = connect();
  await wait(39_000);
  expect(changes).toEqual([true]);
  await wait(8000);
  expect(changes).toEqual([true, false, true]);
});

test("back in the foreground, a phone that waits for its next attempt tries at once", async () => {
  FakeSocket.isRefusing = true;
  const { connection, changes } = connect();
  await wait(50);
  expect(FakeSocket.all.length).toBe(1);
  FakeSocket.isRefusing = false;
  connection.check();
  await wait(50);
  expect(changes).toEqual([false, true]);
});

/** Answers every command as a desktop would. */
function answerCommands(answer: object) {
  FakeSocket.answers = (sock, message) => {
    if (message === "ping") return;
    const { iv } = JSON.parse(message) as { iv: string };
    void encryptE2eeJson({ id: iv, ...answer }, e2eeKey, "ack").then((ack) => sock.say(JSON.stringify(ack)));
  };
}

test("a refusal says what to do: the clock, read-only mode, a message that is too long", async () => {
  connect();
  await wait(50);
  answerCommands({ ok: false, code: "clock", error: "raw" });
  expect(await failure(sendRemotePrompt(viaRelay, "hi"))).toBe(en.remoteProblem.clock);
  answerCommands({ ok: false, code: "read_only", error: "raw" });
  expect(await failure(sendRemoteScreenInput(viaRelay, { action: "click" }))).toBe(en.remote.screenReadOnly);

  for (const [code, text] of [
    ["too_long", en.remoteProblem.tooLong],
    ["too_many_images", en.remoteProblem.tooManyImages],
    ["image_type", en.remoteProblem.imageType],
    ["model_gone", en.remoteProblem.modelGone],
    ["permission_locked", en.remoteProblem.permissionLocked],
    ["unsupported", en.remoteProblem.unsupported],
    ["locked", en.remote.screenLocked],
  ]) {
    answerCommands({ ok: false, code, error: "raw" });
    expect(await failure(sendRemotePrompt(viaRelay, "hi"))).toBe(text);
  }

  answerCommands({ ok: false, error: "Command not allowed" });
  expect(await failure(sendRemotePrompt(viaRelay, "hi"))).toBe(en.remoteProblem.unsupported);

  FakeSocket.answers = (sock) => sock.say(JSON.stringify({ type: "too_large", limit: 256 * 1024 }));
  expect(await failure(sendRemotePrompt(viaRelay, "长".repeat(100_000)))).toBe(en.remoteProblem.tooLong);
  const photo = { id: "i", name: "a.jpg", mimeType: "image/jpeg", dataUrl: "x".repeat(300_000) };
  expect(await failure(sendRemotePrompt(viaRelay, "hi", "s", [photo]))).toBe(en.remoteProblem.imagesTooLarge);
});

test("on Wi-Fi a refusal says the same, and the picture of a hidden screen says where to allow it", async () => {
  globalThis.fetch = (async () => Response.json({ ok: false, code: "clock" }, { status: 400 })) as typeof fetch;
  expect(await failure(sendRemotePrompt(onWifi, "hi"))).toBe(en.remoteProblem.clock);
  globalThis.fetch = (async () =>
    Response.json({ error: { code: "screen_off", message: "raw" } }, { status: 403 })) as typeof fetch;
  expect(await failure(fetchRemoteScreenFrame(onWifi))).toBe(en.remote.screenOff);
});

test("a command for an earlier run is sent again once, for the run the desktop named", async () => {
  const runs: unknown[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const envelope = JSON.parse(String(init?.body)) as { iv: string; ct: string };
    const cmd = await decryptE2eeJson<{ _epoch: string }>(envelope, e2eeKey, "command");
    runs.push(cmd?._epoch);
    if (cmd?._epoch === "run-2") return Response.json({ ok: true }, { status: 202 });
    const ack = await encryptE2eeJson({ id: envelope.iv, ok: false, stale: true, _epoch: "run-2" }, e2eeKey, "ack");
    return Response.json(ack, { status: 409 });
  }) as typeof fetch;
  expect(await failure(sendRemotePrompt(onWifi, "hi"))).toBe("done");
  expect(runs.at(-1)).toBe("run-2");
  expect(runs.length).toBe(2);
});

test("sendRemotePrompt encrypts and forwards image attachments to the paired desktop", async () => {
  type PromptPayload = {
    type?: string;
    text?: string;
    sessionId?: string;
    images?: Array<{ id: string; mimeType: string; dataUrl: string }>;
  };
  const received: PromptPayload[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const envelope = JSON.parse(String(init?.body)) as { iv: string; ct: string };
    const decoded = await decryptE2eeJson<PromptPayload>(envelope, e2eeKey, "command");
    if (decoded) received.push(decoded);
    return Response.json({ ok: true }, { status: 202 });
  }) as typeof fetch;
  const img = {
    id: "img-remote-1",
    name: "photo.jpg",
    mimeType: "image/jpeg",
    dataUrl: "data:image/jpeg;base64,/9j/4AAQ",
  };
  await sendRemotePrompt(onWifi, "describe this", "sess-img", [img]);
  expect(received[0]?.type).toBe("prompt");
  expect(received[0]?.text).toBe("describe this");
  expect(received[0]?.sessionId).toBe("sess-img");
  expect(received[0]?.images).toEqual([img]);
});

test("a refused second connection does not end the first, which was only slow", async () => {
  const { connection, changes } = connect();
  await wait(100);
  const [first] = FakeSocket.all;
  FakeSocket.answers = () => {};
  FakeSocket.isRefusing = true;
  connection.check();
  for (let i = 0; i < 200 && FakeSocket.all.length < 2; i++) await wait(100);
  expect(FakeSocket.all.length).toBe(2);
  await wait(50);
  first.say("pong");
  await wait(50);
  expect(changes).toEqual([true]);
});

test("a prompt sent again after a lost answer keeps its id, and any other prompt gets a new one", async () => {
  const ids: string[] = [];
  let isLost = true;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const envelope = JSON.parse(String(init?.body)) as { iv: string; ct: string };
    const cmd = await decryptE2eeJson<{ requestId: string }>(envelope, e2eeKey, "command");
    ids.push(cmd?.requestId ?? "");
    if (isLost) throw new Error("connection lost");
    return Response.json({ ok: true }, { status: 202 });
  }) as typeof fetch;
  const photo = (data: string) => ({ id: data, name: "a.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${data}` });
  const send = (text: string, thread: string, data = "AAAA") =>
    failure(sendRemotePrompt(onWifi, text, thread, [photo(data)]));
  await send("again", "t1");
  await send("again", "t1");
  await send("again", "t2");
  await send("other", "t1");
  await send("again", "t1", "BBBB");
  isLost = false;
  expect(await send("again", "t1")).toBe("done");
  expect(await send("again", "t1")).toBe("done");
  const [first, retry, otherThread, otherText, otherImage, arrived, wantedTwice] = ids;
  expect([retry, arrived]).toEqual([first, first]);
  expect(first.length).toBe(32);
  expect(new Set([first, otherThread, otherText, otherImage, wantedTwice]).size).toBe(5);
});

test("once the computer shows a prompt whose answer was lost, the same words are a new request", async () => {
  const ids: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const cmd = await decryptE2eeJson<{ requestId: string }>(JSON.parse(String(init?.body)), e2eeKey, "command");
    ids.push(cmd?.requestId ?? "");
    throw new Error("connection lost");
  }) as typeof fetch;
  const send = () => failure(sendRemotePrompt(onWifi, "go on", "seen"));
  const earlier = { id: "m1", sessionId: "seen", text: "go on" };
  confirmShownPrompts(e2eeKey, [earlier]);
  await send();
  confirmShownPrompts(e2eeKey, [earlier]);
  await send();
  confirmShownPrompts(e2eeKey, [earlier, { ...earlier, id: "m2" }]);
  await send();
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2] === ids[0]).toBe(false);
});

test("a command that works only on the computer is refused on the phone, before it is sent", async () => {
  expect(await failure(sendRemotePrompt(onWifi, "/clear", "t1"))).toBe(
    en.remote.commandOnComputer.replace("{{command}}", "/clear"),
  );
  expect(requests).toEqual([]);
});

const shownState = (over: object) => ({
  sessionsRev: "v1",
  modelName: "m",
  workspaceDir: "",
  isGenerating: true,
  activeSessionId: "t",
  pendingApproval: null,
  ...over,
});

test("on Wi-Fi the phone says what it has, and puts the rest behind it", async () => {
  const asked: string[] = [];
  const answers = [
    shownState({ sessions: [{ id: "t" }], streamingOverlay: { msgId: "a", content: "Hello", reasoning: "", run: "r" } }),
    shownState({
      streamingOverlay: { msgId: "a", content: " world", reasoning: "", run: "r", after: { content: 5, reasoning: 0 } },
    }),
    // A part of a text that this phone does not have
    shownState({
      streamingOverlay: { msgId: "a", content: "!", reasoning: "", run: "r2", after: { content: 40, reasoning: 0 } },
    }),
  ];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    asked.push(new Headers(init?.headers).get("x-stoa-has") ?? "none");
    return Response.json({ ok: true, lanIp: null, state: await encryptE2eeJson(answers[asked.length - 1], e2eeKey, "state") });
  }) as typeof fetch;
  const held = {};
  const shown: unknown[] = [];
  for (const _ of answers) shown.push((await fetchRemoteDesktopStatus(onWifi, "", held)).state?.streamingOverlay);
  expect(asked.map((a) => a.trim())).toEqual(["", "v1 r 5 0", "v1 r 11 0"]);
  expect(shown).toEqual(["Hello", "Hello world", "Hello world"].map((content) => ({ msgId: "a", content, reasoning: "" })));
});

test("through the relay the phone says once that it can put parts together, and shows the whole text", async () => {
  const texts: Array<string | undefined> = [];
  connection = connectRemoteDesktopWs(viaRelay, {
    onStatus: (_online, state) => void (state && texts.push(state.streamingOverlay?.content)),
  });
  await wait(60);
  const [sock] = FakeSocket.all;
  const send = async (streamingOverlay: object, sessions?: object[]) => {
    const isDelta = !sessions;
    const state = shownState({ _epoch: "run-parts", streamingOverlay, sessions });
    sock.say(JSON.stringify({ type: "status", ok: true, state: await encryptE2eeJson(state, e2eeKey, "state", isDelta) }));
    await wait(60);
  };
  await send({ msgId: "a", content: "one", reasoning: "", run: "r" }, []);
  await send({ msgId: "a", content: " two", reasoning: "", run: "r", after: { content: 3, reasoning: 0 } });
  expect(texts).toEqual(["one", "one two"]);
  const commands = sock.sent.filter((m) => m !== "ping").map((m) => JSON.parse(m) as { iv: string; ct: string });
  const types = await Promise.all(commands.map((c) => decryptE2eeJson<{ type: string }>(c, e2eeKey, "command")));
  expect(types.map((c) => c?.type)).toEqual(["reads_parts"]);
});

test("what goes wrong on the way to the computer is said in the user's language", async () => {
  const words = zh.remoteProblem;
  setRemoteLocale("zh");
  const send = (cfg = viaRelay) => failure(sendRemotePrompt(cfg, "hi"));
  expect(await send()).toBe(words.notConnected);
  expect(await send({ ...viaRelay, e2eeKey: undefined })).toBe(words.noKey);

  const first = connect().connection;
  await wait(50);
  FakeSocket.answers = (sock, message) => {
    if (message !== "ping") sock.say(JSON.stringify({ type: "undelivered", id: (JSON.parse(message) as { iv: string }).iv }));
  };
  expect(await send()).toBe(words.desktopOffline);
  answerCommands({ ok: false });
  expect(await send()).toBe(words.refused);
  answerCommands({ ok: false, error: "Unsupported key: F13" });
  expect(await send()).toBe(words.refusedBecause.replace("{{error}}", "Unsupported key: F13"));
  FakeSocket.answers = () => {};
  const unanswered = send();
  await wait(20);
  first.close();
  expect(await unanswered).toBe(words.connectionLost);

  connect();
  await wait(50);
  FakeSocket.answers = (sock, message) => {
    if (message !== "ping") sock.dispatchEvent(Object.assign(new Event("close"), { code: 4003 }));
  };
  expect(await send()).toBe(words.pairingEnded);
});

test("without an answer from the computer the phone says so in the user's language", async () => {
  setRemoteLocale("zh");
  speedUp(100);
  connect();
  await wait(500);
  FakeSocket.answers = (sock, message) => {
    if (message === "ping") sock.say("pong");
  };
  expect(await failure(sendRemotePrompt(viaRelay, "hi"))).toBe(zh.remoteProblem.notConfirmed);
});

test("on Wi-Fi a computer that is away or no longer knows the phone is reported in the user's language", async () => {
  setRemoteLocale("zh");
  const answer = async (reply: () => Response) => {
    globalThis.fetch = (async () => reply()) as typeof fetch;
    return failure(sendRemotePrompt(onWifi, "hi"));
  };
  expect(await answer(() => { throw new TypeError("Network request failed"); })).toBe(zh.remoteProblem.lanUnreachable);
  expect(await answer(() => Response.json({ error: { message: "Unauthorized" } }, { status: 401 }))).toBe(zh.remoteProblem.pairingEnded);
  expect(await answer(() => Response.json({}, { status: 500 }))).toBe(zh.remoteProblem.requestFailed.replace("{{status}}", "500"));
  const strangers = await encryptE2eeJson({ dataUrl: "" }, generateE2eeKey(), "screen_frame");
  globalThis.fetch = (async () => Response.json(strangers)) as typeof fetch;
  expect(await failure(fetchRemoteScreenFrame(onWifi))).toBe(zh.remoteProblem.screenUnreadable);
});

test("after a healthy socket drops, the first reconnect fires quickly without full backoff", async () => {
  const { changes } = connect();
  await wait(80);
  const [first] = FakeSocket.all;
  first.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
  await wait(250);
  expect(FakeSocket.all.length).toBe(2);
  expect(changes).toEqual([true, false, true]);
});

test("pausing while backgrounded suppresses retry churn and returning after >=15s replaces a dead socket within 500ms", async () => {
  const { connection, changes, trips } = connect();
  // Ensure the initial ping/pong handshake finishes before simulating background pause
  for (let i = 0; i < 40 && trips.length === 0; i++) await wait(10);
  expect(trips.length).toBeGreaterThan(0);
  const [dead] = FakeSocket.all;
  connection.pause?.();
  FakeSocket.answers = (sock, message) => {
    if (sock !== dead && message === "ping") setTimeout(() => sock.say("pong"), 20);
  };
  // Returning after 20s away must probe aggressively (350ms) and swap in a fresh socket quickly
  connection.check(20_000);
  await wait(550);
  expect(changes).toEqual([true]);
  expect(FakeSocket.all.map((s) => s.readyState)).toEqual([2, 1]);
});
