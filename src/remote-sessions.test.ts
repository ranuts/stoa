import { expect, test } from "nsh/test";
import { type OpenWork, toRemoteSessions, withOpenThread, withOpenWork } from "./remote-sessions";
import { createAppStore, makeSession, mirrorRemoteSessions } from "./store/useAppStore";
import type { ChatMessage, Session } from "./types";

const ask: ChatMessage = { id: "u", role: "user", content: "question" };
const thread = (id: string, updatedAt: number, reply: Partial<ChatMessage> = {}): Session => ({
  ...makeSession(id),
  id,
  updatedAt,
  messages: [ask, { id: "a", role: "assistant", content: "answer", ...reply }],
});

test("a phone gets every title, and the messages of the threads it opened", () => {
  const sent = toRemoteSessions([thread("a", 1), thread("b", 2, { error: "boom" })], new Set(["a"]));
  expect(sent.map((s) => [s.id, s.loaded, s.messages.length, Boolean(s.failed)])).toEqual([
    ["b", false, 0, true],
    ["a", true, 2, false],
  ]);
});

test("an opened thread is sent however old it is", () => {
  const many = Array.from({ length: 30 }, (_, i) => thread(`t${i}`, i));
  const sent = toRemoteSessions(many, new Set(["t0"]));
  expect(sent.length).toBe(21);
  expect(sent.find((s) => s.id === "t0")?.messages.length).toBe(2);
});

test("long tool arguments are shortened and can still be read", () => {
  const args = JSON.stringify({ path: "/a.ts", content: "x".repeat(50_000) });
  const [sent] = toRemoteSessions(
    [thread("a", 1, { toolCalls: [{ id: "c", name: "write_text_file", args }] })],
    new Set(["a"]),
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
  const [listed] = toRemoteSessions(threads, new Set(["a"]));
  expect(listed.messages[1]?.deliverables?.length).toBe(1);
  expect(listed.messages[1]?.artifacts).toEqual([{ id: "p", title: "Page", lang: "html", version: undefined }]);
  expect(listed.messages[1]?.work).toBe(undefined);

  const [opened] = toRemoteSessions(threads, new Set(["a"]), [{ sessionId: "a", messageId: "a" }]);
  expect(opened.messages[1]?.work?.files).toEqual([{ path: "/a.ts", diff: "+ one\n+ two" }]);
  expect(opened.messages[1]?.work?.artifacts[0]?.content).toBe("<b>hi</b>");
  expect(opened.messages[0]?.work).toBe(undefined);
});

test("a very long change is sent up to a whole line and says so, and a very long page is left out", () => {
  const long = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join("\n");
  const reply = maker(long);
  const threads = [thread("a", 1, { ...reply, artifacts: [{ title: "Page", lang: "html", content: long }] })];
  const [sent] = toRemoteSessions(threads, new Set(["a"]), [{ sessionId: "a", messageId: "a" }]);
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
