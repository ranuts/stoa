import { afterEach, expect, test } from "nsh/test";
import { createAppStore, makeSession } from "../store/useAppStore";
import { createNewestResult } from "./newest-result";

const realInterval = globalThis.setInterval;
afterEach(() => {
  globalThis.setInterval = realInterval;
});

test("while a commit is offered, the phone asks again what can be done, and not for the changes", async () => {
  globalThis.setInterval = ((work: () => void, ms = 0) => realInterval(work, ms / 1000)) as typeof setInterval;
  const store = createAppStore(true);
  const deliverables = [{ path: "a.ts", action: "edited" as const, toolCallId: "c", timestamp: 1 }];
  const work = { files: [], artifacts: [] };
  const show = (over: object) =>
    store.sessions.set([{ ...makeSession("t"), id: "t", messages: [{ id: "a1", role: "assistant", content: "", deliverables, ...over }] }]);
  show({ work });
  store.activeSessionId.set("t");
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://192.168.1.10:11435", token: "t" }]);
  store.remoteConnected.set(true);
  const asked: Array<boolean | undefined> = [];
  const requestWork = async (_cfg: unknown, _thread: string, _reply: string, actionsOnly?: boolean) => void asked.push(actionsOnly);
  const result = createNewestResult({ store, isMirroring: () => true, requestWork });
  const offer = { files: ["a.ts"], branch: "main", isMain: true, canOpenPr: true };
  store.workActions.set({ a1: { undoable: [], offer, done: null } });
  await new Promise((r) => setTimeout(r, 150));
  store.remoteConnected.set(false);
  expect(asked.slice(0, 2)).toEqual([false, true]);
  // The computer stops sending the changes; the phone keeps them
  show({});
  expect(result.work()).toEqual(work);
});
