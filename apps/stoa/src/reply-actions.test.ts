import type { CommitOffer } from "@stoa/core/protocol";
import { expect, test } from "nsh/test";
import en from "../locales/en.json";
import { suggestedMessage } from "./commit-request";
import { createReplyActions } from "./controllers/reply-actions";
import { createAppStore, makeSession } from "./store/useAppStore";
import type { ChatMessage, Session } from "./types";

const reply: ChatMessage = {
  id: "a",
  role: "assistant",
  content: "Done",
  toolCalls: [{ id: "t", name: "write_text_file", args: JSON.stringify({ path: "a.ts", content: "x" }), result: "ok", status: "done" }],
};

function desk(session: Partial<Session> = {}, isTaken = false) {
  const store = createAppStore(false);
  store.locale.set("en");
  store.sessions.set([{ ...makeSession("t"), id: "s", workspaceDir: "/work", messages: [reply], ...session }]);
  const calls: string[] = [];
  let offer: CommitOffer | null = { files: ["a.ts"], branch: "main", isMain: true, canOpenPr: true };
  let prError = "";
  const actions = createReplyActions({
    store,
    ensureMessagesLoaded: async () => true,
    updateSession: (id, fn) => store.sessions.update((list) => list.map((s) => (s.id === id ? fn(s) : s))),
    isFolderTaken: () => isTaken,
    commits: {
      offer: async (folder) => {
        calls.push(`offer ${folder}`);
        return offer;
      },
      commit: async (_folder, _offer, message, isOwn) => {
        calls.push(`commit ${message} ${isOwn}`);
        offer = null;
        return { hash: "abc", branch: isOwn ? "stoa/x" : "main" };
      },
      openPr: async (_folder, branch) => {
        calls.push(`pr ${branch}`);
        if (prError) throw new Error(prError);
        return "https://github.com/a/b/pull/1";
      },
    },
  });
  return {
    store,
    calls,
    actions,
    failPr: (why: string) => {
      prError = why;
    },
    commit: (wanted: Partial<Parameters<typeof actions.commit>[2]> = {}) =>
      actions.commit("s", "a", { message: "Fix", branch: "main", opensPr: false, ...wanted }),
    saved: () => store.sessions()[0].messages[0].commit,
  };
}

test("a commit is remembered with its reply, and there is nothing left to commit", async () => {
  const d = desk();
  await d.actions.look("s", "a");
  expect(d.store.workActions().a.offer?.branch).toBe("main");
  expect(await d.commit()).toEqual({ text: en.commit.done.replace("{{hash}}", "abc").replace("{{branch}}", "main") });
  expect(d.saved()?.hash).toBe("abc");
  expect([d.store.workActions().a.offer, d.store.workActions().a.done?.hash]).toEqual([null, "abc"]);
  expect(await d.commit()).toEqual({ text: en.commit.nothing, isFailure: true });
});

test("a pull request that failed is tried again without a second commit", async () => {
  const d = desk();
  d.failPr("not signed in");
  expect(await d.commit({ opensPr: true })).toEqual({ text: en.commit.prFailed.replace("{{error}}", "not signed in"), isFailure: true });
  expect(d.saved()?.prError).toBe("not signed in");
  d.failPr("");
  expect(await d.commit({ opensPr: true, branch: "stoa/x" })).toEqual({ text: en.commit.prOpened });
  expect(d.saved()).toEqual({ hash: "abc", branch: "stoa/x", prUrl: "https://github.com/a/b/pull/1", prError: undefined });
  expect(d.calls.filter((c) => c.startsWith("commit"))).toEqual(["commit Fix true"]);
});

test("nothing is committed to another branch than the one shown, or while a reply changes the folder", async () => {
  const d = desk();
  expect(await d.commit({ branch: "dev" })).toEqual({ text: en.commit.branchChanged.replace("{{branch}}", "main"), isFailure: true });
  const busy = desk({}, true);
  expect(await busy.commit()).toEqual({ text: en.commit.folderBusy, isFailure: true });
  expect([...d.calls, ...busy.calls].filter((c) => c.startsWith("commit"))).toEqual([]);
});

test("changes in a separate copy, or left behind elsewhere, are not offered from the project's own folder", async () => {
  const inCopy = desk({ workCopy: { root: "/copy" } as unknown as Session["workCopy"] });
  const left = desk({ messages: [{ ...reply, filesElsewhere: "discarded" }] });
  for (const d of [inCopy, left]) {
    expect(await d.commit()).toEqual({ text: en.commit.nothing, isFailure: true });
    expect(d.calls).toEqual([]);
  }
});

test("the first message is what the user asked for, in one line", () => {
  expect(suggestedMessage("  Fix the button\nand more")).toBe("Fix the button");
  expect(suggestedMessage("a".repeat(100)).length).toBe(72);
  expect(suggestedMessage(undefined)).toBe("");
});
