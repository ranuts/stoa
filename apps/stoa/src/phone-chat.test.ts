import { expect, test } from "nsh/test";
import { plainPreview } from "./notifications";
import {
  createAppStore,
  makeSession,
  mirrorRemoteSessions,
  openOrCreateEmptyThread,
  restoreLocalSessions,
} from "./store/useAppStore";
import type { Session } from "./types";

const desktopThread = (): Session => ({
  ...makeSession("desktop"),
  messages: [{ id: "m1", role: "user", content: "desktop" }],
});

test("a thread started on the phone stays open until the desktop lists it, then becomes the desktop's", () => {
  const store = createAppStore(true);
  const theirs = desktopThread();
  mirrorRemoteSessions(store, [theirs], theirs.id);
  const started = openOrCreateEmptyThread(store);
  store.sessions.update((list) =>
    list.map((s) =>
      s.id === started.id ? { ...s, messages: [{ id: "p1", role: "user", content: "hi" }] } : s,
    ),
  );
  mirrorRemoteSessions(store, [theirs], theirs.id);
  expect(store.activeSession().id).toBe(started.id);
  expect(store.activeSession().messages.length).toBe(1);

  const answered: Session = {
    ...started,
    messages: [
      { id: "d1", role: "user", content: "hi" },
      { id: "d2", role: "assistant", content: "hello" },
    ],
  };
  mirrorRemoteSessions(store, [answered, theirs], theirs.id);
  expect(store.sessions().map((s) => s.id)).toEqual([started.id, theirs.id]);
  expect(store.activeSession().messages.map((m) => m.content)).toEqual(["hi", "hello"]);
});

test("unpairing drops a thread that was started for the desktop", () => {
  const store = createAppStore(true);
  const theirs = desktopThread();
  mirrorRemoteSessions(store, [theirs], theirs.id);
  const started = openOrCreateEmptyThread(store);
  restoreLocalSessions(store);
  expect(store.sessions().some((s) => s.id === started.id)).toBe(false);
});

test("a notification shows short plain text, not Markdown", () => {
  expect(plainPreview("**Done**: see [the log](https://example.com) and `bun test`")).toBe(
    "Done: see the log and bun test",
  );
  expect(plainPreview("x".repeat(500)).length).toBe(140);
});
