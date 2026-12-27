import { expect, test } from "nsh/test";
import { toRemoteSessions, withOpenThread } from "./remote-sessions";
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
