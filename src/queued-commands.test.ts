import { expect, test } from "nsh/test";
import { SLASH_COMMANDS } from "./commands";
import { dispatchSlashCommand, type SlashActionContext } from "./controllers/slash-actions";
import {
  createAppStore,
  makeSession,
  mirrorRemoteSessions,
  restoreLocalSessions,
} from "./store/useAppStore";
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
