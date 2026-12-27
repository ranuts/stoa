import { expect, test } from "bun:test";
import type { WebMessage, WebThread } from "./web-providers";
import { saveThreads, syncThreads } from "./web-threads";

/** One browser's storage, shared by its tabs. */
function browserStore(capacity = Number.POSITIVE_INFINITY) {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const others = [...map].reduce((sum, [k, v]) => (k === key ? sum : sum + v.length), 0);
      if (others + value.length > capacity) throw new DOMException("full", "QuotaExceededError");
      map.set(key, value);
    },
  };
}

function thread(id: string, updatedAt: number, text = "hi", dataUrl?: string): WebThread {
  const attachments = dataUrl ? [{ id: "f", name: "p.png", kind: "image" as const, dataUrl, size: 1 }] : undefined;
  return {
    id,
    title: id,
    messages: [{ id: `${id}-m`, role: "user", content: text, attachments, createdAt: updatedAt }],
    createdAt: updatedAt,
    updatedAt,
  };
}

const ids = (threads: WebThread[]) => threads.map((t) => t.id);
const reopened = (store: ReturnType<typeof browserStore>) => syncThreads(store, []);

test("two tabs keep each other's conversations, and the later copy of the same one", () => {
  const store = browserStore();
  const shared = thread("shared", 1);
  saveThreads(store, [shared]);
  const tabB = syncThreads(store, []);

  saveThreads(store, [{ ...shared, title: "newer", titledAt: 5, updatedAt: 5 }, thread("a", 3)]);
  const { threads } = saveThreads(store, [...tabB, thread("b", 4)]);

  expect(ids(threads)).toEqual(["shared", "b", "a"]);
  expect(threads[0].title).toBe("newer");
  expect(reopened(store)).toEqual(threads);
});

test("a deleted conversation is not brought back by a tab that still shows it, but undo brings it back", () => {
  const store = browserStore();
  const doomed = thread("doomed", 1);
  const tabB = saveThreads(store, [doomed, thread("kept", 2)]).threads;

  const tabA = saveThreads(store, tabB, { remove: ["doomed"] }).threads;
  expect(ids(tabA)).toEqual(["kept"]);
  expect(ids(saveThreads(store, tabB).threads)).toEqual(["kept"]);

  saveThreads(store, [...tabA, doomed], { restore: ["doomed"] });
  expect(ids(reopened(store))).toEqual(["kept", "doomed"]);
});

test("keeps more than 40 conversations and more than 80 messages", () => {
  const store = browserStore();
  const long = thread("long", 0);
  long.messages = Array.from({ length: 100 }, (_, i) => ({ ...long.messages[0], id: `m${i}` }));
  const { unsaved } = saveThreads(store, [long, ...Array.from({ length: 50 }, (_, i) => thread(`t${i}`, i + 1))]);
  expect(unsaved).toBeNull();
  expect(reopened(store)).toHaveLength(51);
  expect(reopened(store).at(-1)?.messages).toHaveLength(100);
});

test("without room, leaves out the oldest files first and says so", () => {
  const store = browserStore(1500);
  const image = "x".repeat(700);
  const { threads, unsaved } = saveThreads(store, [thread("old", 1, "hi", image), thread("new", 2, "hi", image)]);
  expect(unsaved).toBe("attachments");
  expect(threads[1].messages[0].attachments?.[0].dataUrl).toBe(image);

  const [newest, oldest] = reopened(store);
  expect(newest.messages[0].attachments?.[0].dataUrl).toBe(image);
  expect(oldest.messages[0].attachments?.[0]).toEqual({ id: "f", name: "p.png", kind: "image", size: 1 });
});

test("says when nothing could be saved, and keeps what was saved before", () => {
  const store = browserStore(600);
  saveThreads(store, [thread("first", 1)]);
  const { threads, unsaved } = saveThreads(store, [thread("first", 1), thread("huge", 2, "x".repeat(900))]);
  expect(unsaved).toBe("all");
  expect(ids(threads)).toEqual(["huge", "first"]);
  expect(ids(reopened(store))).toEqual(["first"]);
});

/** A conversation of question and answer pairs; `at` orders them. */
function pair(name: string, at: number, answer: string, change: Partial<WebMessage> = {}): WebMessage[] {
  return [
    { id: `${name}-q`, role: "user", content: name, createdAt: at },
    { id: `${name}-a`, role: "assistant", content: answer, createdAt: at, ...change },
  ];
}
const chat = (messages: WebMessage[], change: Partial<WebThread> = {}): WebThread => ({
  id: "chat",
  title: "chat",
  messages,
  createdAt: 0,
  updatedAt: 1,
  ...change,
});
const contents = (t: WebThread) => t.messages.map((m) => m.content);

test("two tabs answering in one conversation keep both answers, in the order they were asked", () => {
  const store = browserStore();
  const alpha = pair("alpha", 1, "", { incomplete: "cut-off" });
  saveThreads(store, [chat(alpha)], { liveId: "alpha-a" });
  const tabB = chat([...syncThreads(store, [])[0].messages, ...pair("gamma", 2, "answer to ga", { incomplete: "cut-off" })], { updatedAt: 9 });

  saveThreads(store, [chat(pair("alpha", 1, "answer to alpha"), { updatedAt: 5 })]);
  const { threads } = saveThreads(store, [tabB], { liveId: "gamma-a" });

  expect(contents(threads[0])).toEqual(["alpha", "answer to alpha", "gamma", "answer to ga"]);
  expect(contents(reopened(store)[0])).toEqual(contents(threads[0]));
  // The one being written here stays the same object, so that it can go on.
  expect(threads[0].messages[3]).toBe(tabB.messages[3]);
});

test("an answer that another tab replaced does not come back", () => {
  const store = browserStore();
  const old = chat(pair("alpha", 1, "a long first answer"));
  saveThreads(store, [old]);
  const again: WebMessage = { id: "new-a", role: "assistant", content: "second", createdAt: 3 };
  saveThreads(store, [chat([old.messages[0], again], { replaced: ["alpha-a"] })]);

  expect(contents(saveThreads(store, [{ ...old, updatedAt: 9 }]).threads[0])).toEqual(["alpha", "second"]);
});

test("a new name does not undo messages, nor messages a new name", () => {
  const store = browserStore();
  const before = chat(pair("alpha", 1, "answer"));
  saveThreads(store, [chat([...before.messages, ...pair("beta", 2, "more")], { updatedAt: 9 })]);
  const { threads } = saveThreads(store, [{ ...before, title: "renamed", titledAt: 5 }]);
  expect(threads[0].title).toBe("renamed");
  expect(threads[0].messages).toHaveLength(4);

  saveThreads(store, [{ ...before, updatedAt: 20 }]);
  expect(reopened(store)[0].title).toBe("renamed");
});

test("an answer that was just stopped counts as stopped, not as still being written", () => {
  const store = browserStore();
  const msg: WebMessage = {
    id: "a",
    role: "assistant",
    content: "half",
    incomplete: "cut-off",
    isWriting: true,
    writtenAt: 1000,
    createdAt: 1,
  };
  const writing: WebThread = { ...thread("t", 1), messages: [msg] };
  saveThreads(store, [writing], { liveId: "a" });
  const other = syncThreads(store, []);
  const stopped = { ...writing, messages: [{ ...msg, isWriting: undefined, writtenAt: 1500 }] };
  expect(saveThreads(store, [stopped]).threads[0].messages[0].isWriting).toBeUndefined();
  expect(syncThreads(store, other)[0].messages[0].isWriting).toBeUndefined();
});
