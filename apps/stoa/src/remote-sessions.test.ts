import { expect, test } from "nsh/test";
import { encryptE2eeJson, generateE2eeKey } from "./e2ee";
import type { RemoteDesktopSnapshot } from "./gateway";
import { messageWork } from "./message-work";
import {
  createSessionsGate,
  fitSnapshot,
  type OpenWork,
  toRemoteSessions as fitSessions,
  withOpenThread,
  withOpenWork,
} from "./remote-sessions";
import { createAppStore, makeSession, mirrorRemoteSessions } from "./store/useAppStore";
import type { ChatMessage, Session, ToolCallRecord } from "./types";

/** What the relay takes in one message. */
const LIMIT = 2 * 1024 * 1024;
const toRemoteSessions = (sessions: Session[], open: string[], works: OpenWork[] = []) =>
  fitSessions(sessions, open, works, LIMIT);

const ask: ChatMessage = { id: "u", role: "user", content: "question" };
const thread = (id: string, updatedAt: number, reply: Partial<ChatMessage> = {}): Session => ({
  ...makeSession(id),
  id,
  updatedAt,
  messages: [ask, { id: "a", role: "assistant", content: "answer", ...reply }],
});

test("a phone gets every title, and the messages of the threads it opened", () => {
  const sent = toRemoteSessions([thread("a", 1), thread("b", 2, { error: "boom" })], ["a"]);
  expect(sent.map((s) => [s.id, s.loaded, s.messages.length, Boolean(s.failed)])).toEqual([
    ["b", false, 0, true],
    ["a", true, 2, false],
  ]);
});

test("an opened thread is sent however old it is", () => {
  const many = Array.from({ length: 30 }, (_, i) => thread(`t${i}`, i));
  const sent = toRemoteSessions(many, ["t0"]);
  expect(sent.length).toBe(21);
  expect(sent.find((s) => s.id === "t0")?.messages.length).toBe(2);
});

test("long tool arguments are shortened and can still be read", () => {
  const args = JSON.stringify({ path: "/a.ts", content: "x".repeat(50_000) });
  const [sent] = toRemoteSessions(
    [thread("a", 1, { toolCalls: [{ id: "c", name: "write_text_file", args }] })],
    ["a"],
  );
  const short = sent.messages[1]?.toolCalls?.[0]?.args ?? "";
  expect(short.length < 3000).toBe(true);
  expect(JSON.parse(short).path).toBe("/a.ts");
});

test("the thread opened last stays among those sent when the list is full", () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g"].reduce(withOpenThread, [] as string[]);
  expect(ids[0]).toBe("g");
  expect(ids.length).toBe(6);
  expect(withOpenThread(ids, "c")[0]).toBe("c");
});

test("a phone keeps what it already read until the thread moves on", () => {
  const store = createAppStore(true);
  mirrorRemoteSessions(store, [thread("a", 1)], "a");
  const titleOnly = (updatedAt: number): Session => ({
    ...thread("a", updatedAt),
    messages: [],
    messagesLoaded: false,
  });
  mirrorRemoteSessions(store, [titleOnly(1)], "a");
  expect(store.activeSession().messages.length).toBe(2);
  expect(store.activeSession().messagesLoaded).toBe(true);
  mirrorRemoteSessions(store, [titleOnly(2)], "a");
  expect(store.activeSession().messagesLoaded).toBe(false);
});

const write = (path: string, content: string) => ({
  id: `write-${path}`,
  name: "write_text_file",
  args: JSON.stringify({ path, content }),
  result: "ok",
});
const maker = (content: string): Partial<ChatMessage> => ({
  toolCalls: [write("/a.ts", content)],
  deliverables: [{ path: "/a.ts", action: "created", toolCallId: "write-/a.ts", timestamp: 1 }],
  artifacts: [{ id: "p", title: "Page", lang: "html", content: "<b>hi</b>" }],
});

test("a phone sees what a reply changed and made, and gets the content once it opens it", () => {
  const threads = [thread("a", 1, maker("one\ntwo"))];
  const [listed] = toRemoteSessions(threads, ["a"]);
  expect(listed.messages[1]?.deliverables?.length).toBe(1);
  expect(listed.messages[1]?.artifacts).toEqual([{ id: "p", title: "Page", lang: "html", version: undefined }]);
  expect(listed.messages[1]?.work).toBe(undefined);

  const [opened] = toRemoteSessions(threads, ["a"], [{ sessionId: "a", messageId: "a" }]);
  expect(opened.messages[1]?.work?.files).toEqual([{ path: "/a.ts", diff: "+ one\n+ two" }]);
  expect(opened.messages[1]?.work?.artifacts[0]?.content).toBe("<b>hi</b>");
  expect(opened.messages[0]?.work).toBe(undefined);
});

test("a very long change is sent up to a whole line and says so, and a very long page is left out", () => {
  const long = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join("\n");
  const reply = maker(long);
  const threads = [thread("a", 1, { ...reply, artifacts: [{ title: "Page", lang: "html", content: long }] })];
  const [sent] = toRemoteSessions(threads, ["a"], [{ sessionId: "a", messageId: "a" }]);
  const work = sent.messages[1]?.work;
  expect(work?.files[0]?.isClipped).toBe(true);
  expect(/^\+ line \d+$/.test(work?.files[0]?.diff.split("\n").at(-1) ?? "")).toBe(true);
  expect(work?.artifacts[0]?.content).toBe(null);
  expect(JSON.stringify(sent).length < 100_000).toBe(true);
});

test("only the replies opened last are sent in full", () => {
  const open = ["a", "b", "c"].reduce(
    (list, messageId) => withOpenWork(list, { sessionId: "s", messageId }),
    [] as OpenWork[],
  );
  expect(open.map((o) => o.messageId)).toEqual(["c", "b"]);
  expect(withOpenWork(open, { sessionId: "s", messageId: "b" }).map((o) => o.messageId)).toEqual(["b", "c"]);
});

const snapshot = (over: Partial<RemoteDesktopSnapshot>): RemoteDesktopSnapshot => ({
  sessionsRev: "run-1",
  modelName: "m",
  workspaceDir: "/w",
  isGenerating: false,
  activeSessionId: "a",
  streamingOverlay: null,
  pendingApproval: null,
  ...over,
});
/** The characters that a state takes on the wire. */
async function wireLength(state: RemoteDesktopSnapshot): Promise<number> {
  return JSON.stringify(await encryptE2eeJson({ ...state }, generateE2eeKey(), "state")).length;
}

/** Forty messages with long Chinese answers and the steps that led to them. */
const agentThread = (id: string, updatedAt: number, steps: number): Session => ({
  ...makeSession(id),
  id,
  updatedAt,
  messages: Array.from({ length: 40 }, (_, i): ChatMessage =>
    i % 2 === 0
      ? { id: `${id}-${i}`, role: "user", content: "请继续" }
      : {
          id: `${id}-${i}`,
          role: "assistant",
          content: "这是一段很长的中文回答。".repeat(150),
          reasoning: "先想一想。".repeat(600),
          toolCalls: Array.from({ length: steps }, (_, n) => ({
            id: `${id}-${i}-${n}`,
            name: "read_text_file",
            args: JSON.stringify({ path: `/源代码/${n}.ts`, note: "说明".repeat(1500) }),
            result: "文件内容".repeat(400),
          })),
        },
  ),
});

test("three long threads fit into one relay message, the one read last in full detail", async () => {
  const threads = [agentThread("a", 1, 12), agentThread("b", 2, 12), agentThread("c", 3, 12)];
  const sessions = toRemoteSessions(threads, ["a", "b", "c"]);
  expect((await wireLength(snapshot({ sessions }))) <= LIMIT).toBe(true);
  const byId = (id: string) => sessions.find((s) => s.id === id);
  expect(sessions.length).toBe(3);
  expect(byId("a")?.loaded).toBe(true);
  expect(byId("a")?.messages.at(-1)?.id).toBe("a-39");
  expect(byId("b")?.messages.at(-1)?.id).toBe("b-39");
  expect((byId("a")?.messages.length ?? 0) > (byId("b")?.messages.length ?? 0)).toBe(true);
  // Asked for again, it becomes the one that gets the room
  expect(byId("c")).toEqual({ id: "c", title: "c", updatedAt: 3, loaded: false, messages: [] });
  const asked = toRemoteSessions(threads, withOpenThread(["a", "b", "c"], "c")).find((s) => s.id === "c");
  expect(asked?.loaded).toBe(true);
  expect(asked?.messages.length).toBe(byId("a")?.messages.length);
});

test("a message of 1.6 million characters arrives shortened, and says so", async () => {
  for (const text of ["x", "长", "\n"]) {
    const long = thread("a", 1, { content: text.repeat(1_600_000) });
    const sessions = toRemoteSessions([long, agentThread("b", 2, 12)], ["a", "b"]);
    expect((await wireLength(snapshot({ sessions }))) <= LIMIT).toBe(true);
    const sent = sessions.find((s) => s.id === "a");
    expect(sent?.messages.length).toBe(2);
    expect(sent?.messages[0]?.shortened).toBe(undefined);
    expect(sent?.messages[1]?.shortened).toBe(true);
    expect((sent?.messages[1]?.content.length ?? 0) > 50_000).toBe(true);
  }
});

test("replies with sixty steps keep their steps, and a thread too long for one message its newest replies", async () => {
  const sessions = toRemoteSessions([agentThread("a", 1, 60)], ["a"]);
  expect((await wireLength(snapshot({ sessions }))) <= LIMIT).toBe(true);
  const messages = sessions[0]?.messages ?? [];
  expect(messages.length >= 10).toBe(true);
  expect(messages.at(-1)?.id).toBe("a-39");
  expect(messages.at(-1)?.toolCalls?.length).toBe(60);
  expect(messages.at(-1)?.shortened).toBe(undefined);
  expect(JSON.parse(messages.at(-1)?.toolCalls?.[0]?.args ?? "").path).toBe("/源代码/0.ts");
});

test("whatever else a state holds leaves room for the threads", async () => {
  const sessions = toRemoteSessions([agentThread("a", 1, 60), agentThread("b", 2, 60)], ["a", "b"]);
  const state = snapshot({
    sessions,
    streamingOverlay: { msgId: "m", content: `${"写".repeat(900_000)}结尾`, reasoning: "想".repeat(900_000) },
    pendingApproval: { id: "p", toolName: "run_command", summary: "s", detail: "细".repeat(900_000) },
    pendingQuestion: { id: "q", question: "问".repeat(900_000), options: ["是", "否"] },
  });
  for (const limit of [LIMIT, LIMIT / 2, LIMIT / 8]) {
    const fitted = fitSnapshot(
      { ...state, sessions: fitSessions([agentThread("a", 1, 60)], ["a"], [], limit) },
      limit,
    );
    expect((await wireLength(fitted)) <= limit).toBe(true);
    expect(fitted.streamingOverlay?.content.endsWith("结尾")).toBe(true);
    expect(fitted.pendingApproval?.shortened).toBe(true);
    expect(fitted.pendingQuestion?.options).toEqual(["是", "否"]);
  }
});

test("a change opened on a phone comes even with a thread that fills the message", async () => {
  const long = agentThread("a", 1, 60);
  const last = long.messages.at(-1);
  if (!last) throw new Error("no reply");
  const reply = { ...last, ...maker("行\n".repeat(60_000)) };
  const threads = [{ ...long, messages: [...long.messages.slice(0, -1), reply] }];
  const sessions = toRemoteSessions(threads, ["a"], [{ sessionId: "a", messageId: reply.id }]);
  expect((await wireLength(snapshot({ sessions }))) <= LIMIT).toBe(true);
  expect(sessions[0]?.messages.at(-1)?.work?.files[0]?.path).toBe("/a.ts");
});

/** What a phone shows after each state, as the lifecycle controller hands it over. */
const receive = (store: ReturnType<typeof createAppStore>, sent: ReturnType<typeof toRemoteSessions>) =>
  mirrorRemoteSessions(
    store,
    sent.map((s) => ({
      ...makeSession(s.id),
      id: s.id,
      updatedAt: s.updatedAt,
      messages: s.messages.map(({ id, role, content, work }) => ({ id, role, content, work })),
      messagesLoaded: s.loaded !== false,
    })),
    "a",
    Object.fromEntries(sent.map((s) => [s.id, { omitted: s.omitted ?? 0, isPartial: s.partial === true }])),
  );
const longThread = (id: string, updatedAt: number, count = 40, chars = 60_000): Session => ({
  ...makeSession(id),
  id,
  updatedAt,
  messages: Array.from({ length: count }, (_, i) => ({
    id: `${id}-${i}`,
    role: i % 2 ? "assistant" : "user",
    content: "x".repeat(chars),
  })),
});

test("a phone keeps the longer copy of a thread that was cut for another one", () => {
  const all = [longThread("a", 1), longThread("b", 2)];
  const store = createAppStore(true);
  receive(store, toRemoteSessions(all, ["a"]));
  const read = store.activeSession().messages.length;
  const older = store.remoteCuts().a?.omitted;
  expect(older).toBe(40 - read);
  const cut = toRemoteSessions(all, ["b", "a"]);
  const cutThread = cut.find((s) => s.id === "a");
  expect((cutThread?.messages.length ?? 0) < read).toBe(true);
  expect(cutThread?.partial).toBe(true);
  receive(store, cut);
  expect(store.activeSession().messages.length).toBe(read);
  expect(store.remoteCuts().a?.omitted).toBe(older);
  // Once the thread moved on, only what came is true
  receive(store, toRemoteSessions([longThread("a", 3), all[1]], ["b", "a"]));
  expect(store.activeSession().messages.length).toBe(cutThread?.messages.length);
  expect(store.remoteCuts().a?.isPartial).toBe(true);
});

test("a message shortened only because its thread came second is whole again once the thread is first", () => {
  const long = { ...longThread("a", 1, 2), messages: [ask, { ...ask, id: "r", content: "x".repeat(290_000) }] };
  const all = [long, longThread("b", 2, 40, 24_000)];
  const inOrder = (ids: string[]) => fitSessions(all, ids, [], LIMIT * 0.9);
  const store = createAppStore(true);
  const shown = () => store.sessions().find((s) => s.id === "a")?.messages.at(-1)?.content.length ?? 0;
  receive(store, inOrder(["b", "a"]));
  expect(shown() < 290_000).toBe(true);
  expect(store.remoteCuts().a?.isPartial).toBe(true);
  receive(store, inOrder(["a", "b"]));
  expect(shown()).toBe(290_000);
  receive(store, inOrder(["b", "a"]));
  expect(shown()).toBe(290_000);
});

test("messages past the fortieth are counted, and asking again brings no more of them", () => {
  const [sent] = toRemoteSessions([longThread("a", 1, 50, 10)], ["a"]);
  expect([sent.messages.length, sent.omitted, sent.partial]).toEqual([40, 10, undefined]);
});

test("the changes of an older reply come with that reply, and leave the newest messages their room", async () => {
  const long = longThread("a", 1, 60);
  const asked = { ...long.messages[21], ...maker("line\n".repeat(5000)) };
  const threads = [{ ...long, messages: long.messages.map((m) => (m.id === asked.id ? asked : m)) }];
  const [before] = toRemoteSessions(threads, ["a"]);
  expect(before.messages.some((m) => m.id === asked.id)).toBe(false);
  const sessions = toRemoteSessions(threads, ["a"], [{ sessionId: "a", messageId: asked.id }]);
  const [sent] = sessions;
  expect(sent.messages[0]?.id).toBe(asked.id);
  expect(sent.messages[0]?.work?.files[0]?.diff.split("\n").length).toBe(5000);
  expect(sent.messages.length >= before.messages.length - 1).toBe(true);
  expect((await wireLength(snapshot({ sessions }))) <= LIMIT).toBe(true);
  // And the phone that still shows more keeps that, with the work
  const store = createAppStore(true);
  receive(store, toRemoteSessions(threads, ["a"]));
  const shown = store.activeSession().messages.length;
  const newest = threads[0].messages.at(-1);
  if (!newest) throw new Error("no reply");
  receive(store, toRemoteSessions(threads, ["b", "a"], [{ sessionId: "a", messageId: newest.id }]));
  expect(store.activeSession().messages.length >= shown).toBe(true);
  expect(Boolean(store.activeSession().messages.at(-1)?.work)).toBe(true);
});

test("an older reply that was asked for joins the longer copy a phone already has", () => {
  const long = longThread("a", 1, 40, 10);
  const store = createAppStore(true);
  const send = (messages: ChatMessage[], omitted: number) =>
    receive(store, [{ id: "a", title: "a", updatedAt: 1, messages, omitted, partial: true }]);
  send(long.messages.slice(20), 20);
  send([{ ...long.messages[5], ...maker("line") }, ...long.messages.slice(30)], 29);
  const shown = store.activeSession().messages;
  expect(shown.map((m) => m.id)).toEqual(["a-5", ...long.messages.slice(20).map((m) => m.id)]);
  expect(store.remoteCuts().a?.omitted).toBe(19);
});

test("attached images on user messages survive desktop-to-phone snapshot sync within budget", () => {
  const img = {
    id: "img-1",
    dataUrl: "data:image/jpeg;base64,AAAA",
    mimeType: "image/jpeg",
    name: "screenshot.jpg",
  };
  const oversized = {
    id: "img-huge",
    dataUrl: `data:image/jpeg;base64,${"A".repeat(500_000)}`,
    mimeType: "image/jpeg",
    name: "huge.jpg",
  };
  const s: Session = {
    ...makeSession("a"),
    id: "a",
    updatedAt: 1,
    messages: [
      { id: "u1", role: "user", content: "fix this", images: [img, oversized] },
      { id: "a1", role: "assistant", content: "done" },
    ],
  };
  const [sent] = toRemoteSessions([s], ["a"]);
  expect(sent.messages[0]?.images).toEqual([img]);
});

test("while a reply runs the threads are sent now and then, but at once when something else is shown", () => {
  const gate = createSessionsGate(2500);
  expect(gate("a", true, 10_000)).toBe(0);
  expect(gate("a", true, 10_500)).toBe(2000);
  // A question to the person, or another thread
  expect(gate("a?", true, 10_600)).toBe(0);
  expect(gate("a?", true, 13_100)).toBe(0);
  // The reply ended
  expect(gate("a?", false, 13_200)).toBe(0);
});

test("a phone is told that a reply was cut off, however little of it is sent", () => {
  const cut = toRemoteSessions([thread("a", 1, { truncated: true })], ["a"])[0].messages[1];
  expect(Object.entries(cut ?? {})).toContainEqual(["truncated", true]);
  const long = toRemoteSessions([thread("a", 1, { truncated: true, content: "x".repeat(1_600_000) })], ["a"])[0].messages[1];
  expect([long?.shortened, Object.entries(long ?? {}).some(([k, v]) => k === "truncated" && v === true)]).toEqual([true, true]);
  const short = fitSessions([thread("a", 1, { truncated: true, content: "x".repeat(150_000) })], ["a"], [], 100_000)[0].messages[1];
  expect(JSON.stringify(short)).toContain('"truncated":true');
  // Nothing is added to a whole one, as before
  expect(JSON.stringify(toRemoteSessions([thread("a", 1)], ["a"])).includes("truncated")).toBe(false);
});

test("lines are counted only when it is known what the file held before", () => {
  const linesOf = (call: ToolCallRecord) => {
    const toolCalls = [{ ...call, result: "ok" }];
    const deliverables: ChatMessage["deliverables"] = [{ path: "/a.ts", action: "edited", toolCallId: call.id, timestamp: 1 }];
    return messageWork({ id: "m", role: "assistant", content: "", toolCalls, deliverables }).files[0]?.lines;
  };
  const edit = { path: "/a.ts", old_str: "one", new_str: "one\ntwo" };
  expect(linesOf({ id: "e", name: "edit_file", args: JSON.stringify(edit) })?.added).toBe(1);
  const write = { path: "/a.ts", content: "one\ntwo" };
  expect(linesOf({ id: "no-backup", name: "write_text_file", args: JSON.stringify(write) })).toBe(undefined);
});
