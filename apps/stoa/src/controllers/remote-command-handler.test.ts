import { lastReply } from "../task-state";
import { expect, test } from "nsh/test";
import os from "os";
import en from "../../locales/en.json";
import { SLASH_COMMANDS } from "../commands";
import { CLOUD_PROVIDERS } from "../inference/cloud-presets";
import { createAppStore } from "../store/useAppStore";
import { dispatchRemoteCommand } from "./remote-command-handler";
import type { ApprovalOutcome } from "../harness";
import type { ImageAttachment } from "../types";

/** What the phone had done to the computer's own work, one line each. */
function workOf(done: string[] = []) {
  const did = (what: string) => async (...args: unknown[]) => {
    done.push([what, ...args.filter((a) => typeof a !== "function").map((a) => JSON.stringify(a))].join(" "));
    return what;
  };
  const told = (what: string) => async (...args: unknown[]) => ({ text: await did(what)(...args) });
  return {
    replyActions: { look: async () => undefined, undo: told("undo"), commit: told("commit") },
    mergeCopy: async (id: string, say: (text: string) => void) => {
      await did("merge")(id);
      say("merged");
    },
    discardCopy: async (id: string) => void (await did("discard")(id)),
    terminal: { refresh: async () => void done.push("list"), agentOf: () => "claude" as const, open: async (id: string) => (await did("open")(id)) !== "" },
  };
}

test("dispatchRemoteCommand handles prompt, approval, answer, abort, turn options, model selection, and memory dedup", () => {
  const store = createAppStore(false);
  const prompts: Array<{ text: string; sid?: string; images?: ImageAttachment[] }> = [];
  const kept: string[] = [];
  const loaded: string[] = [];
  const permissions: string[] = [];
  const startedLocal: string[] = [];
  const startedCloud: Array<{ provider: string; model: string }> = [];
  const steered: string[] = [];
  const removedQueued: string[] = [];
  const aborted: string[] = [];

  const ctx = {
    ...workOf(),
    store,
    keepDeletedSession: (id: string) => kept.push(id),
    sendPrompt: (text: string, sid?: string, images?: ImageAttachment[]) =>
      prompts.push({ text, sid, images }),
    abortTurn: (id: string) => void aborted.push(id),
    steerQueued: (sid: string) => steered.push(sid),
    removeQueued: (id: string) => removedQueued.push(id),
    ensureMessagesLoaded: async (sid: string) => {
      loaded.push(sid);
      return true;
    },
    setPermissionMode: (m: "ask" | "readonly" | "auto") => permissions.push(m),
    startLocalModel: (spec: { id: string }) => startedLocal.push(spec.id),
    activateCloudModel: (provider: string, model: string) => startedCloud.push({ provider, model }),
  };

  // 1. Prompt creates missing session and registers remote thread
  dispatchRemoteCommand({ type: "prompt", sessionId: "remote-s1", text: "Hello from phone" }, ctx);
  expect(kept).toEqual(["remote-s1"]);
  expect(store.sessions().some((s) => s.id === "remote-s1")).toBe(true);
  expect(store.remoteThreadIds().includes("remote-s1")).toBe(true);
  expect(prompts).toEqual([{ text: "Hello from phone", sid: "remote-s1", images: [] }]);

  // 1a. An answer typed as a message is a message when the question is gone, one from the card is not
  dispatchRemoteCommand({ type: "answer", questionId: "gone", text: "the left one", sessionId: "remote-s1" }, ctx);
  dispatchRemoteCommand({ type: "answer", questionId: "gone", text: "from the card" }, ctx);
  expect(prompts.splice(1)).toEqual([{ text: "the left one", sid: "remote-s1", images: [] }]);

  // 1b. Image-only and text+image prompts forward attachments intact
  const sampleImg: ImageAttachment = {
    id: "img-1",
    name: "screen.png",
    mimeType: "image/png",
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  };
  dispatchRemoteCommand(
    { type: "prompt", sessionId: "remote-s1", text: "", images: [sampleImg] },
    ctx,
  );
  expect(prompts.at(-1)).toEqual({ text: "", sid: "remote-s1", images: [sampleImg] });

  // 1c. One that comes again under its id, after the gateway forgot it, runs once
  const before = prompts.length;
  for (const requestId of ["again-1", "again-1", "again-2"]) {
    dispatchRemoteCommand({ type: "prompt", sessionId: "remote-s1", text: "Once", requestId }, ctx);
  }
  expect(prompts.length - before).toBe(2);

  // 2. Approval only resolves matching approvalId
  let resolvedApproval: ApprovalOutcome | null = null;
  store.approvals.set([{
    id: "apr-1",
    sessionId: "remote-s1",
    req: {
      toolName: "run_shell",
      summary: "Run command",
      detail: "ls",
      riskLevel: "normal",
    },
    resolve: (out) => {
      resolvedApproval = out;
    },
  }]);
  dispatchRemoteCommand({ type: "approval", approvalId: "wrong-id", decision: "allow-once" }, ctx);
  expect(resolvedApproval).toBeNull();
  dispatchRemoteCommand(
    { type: "approval", approvalId: "apr-1", decision: "deny", feedback: "not now" },
    ctx,
  );
  expect(resolvedApproval).toEqual({ decision: "deny", feedback: "not now" });

  // 3. Abort names its thread; one from an older phone without a name means the running one
  store.runningIds.set(["remote-s1", "other-session"]);
  dispatchRemoteCommand({ type: "abort", sessionId: "other-session" }, ctx);
  dispatchRemoteCommand({ type: "abort", sessionId: "" }, ctx);
  expect(aborted).toEqual(["other-session", "remote-s1"]);
  dispatchRemoteCommand({ type: "steer_queued", sessionId: "remote-s1" }, ctx);
  dispatchRemoteCommand({ type: "remove_queued", id: "q-42" }, ctx);
  expect(steered).toEqual(["remote-s1"]);
  expect(removedQueued).toEqual(["q-42"]);

  // 4. Turn options & permissions
  dispatchRemoteCommand({ type: "set_permission", mode: "readonly" }, ctx);
  expect(permissions).toEqual(["readonly"]);
  dispatchRemoteCommand({ type: "set_turn_options", webSearchEnabled: false, enableThinking: false }, ctx);
  expect(store.webSearchEnabled()).toBe(false);
  expect(store.enableThinking()).toBe(false);

  // 5. Model selection (local & cloud)
  dispatchRemoteCommand({ type: "select_model", modelId: "local:gemma4-12b" }, ctx);
  expect(store.autoRoute()).toBe(false);
  expect(store.routeTarget()).toBe("local");
  expect(startedLocal).toEqual(["gemma4-12b"]);

  dispatchRemoteCommand({ type: "select_model", modelId: "cloud:openai:gpt-5.4" }, ctx);
  expect(startedCloud).toEqual([{ provider: "openai", model: "gpt-5.4" }]);

  // 6. Memory addition deduplicates case-insensitively
  dispatchRemoteCommand(
    { type: "add_memory", id: "m1", content: "Prefer Bun", scope: "global", createdAt: 1000 },
    ctx,
  );
  dispatchRemoteCommand(
    { type: "add_memory", id: "m2", content: "  prefer bun  ", scope: "global", createdAt: 2000 },
    ctx,
  );
  expect(store.memories().length).toBe(1);
  expect(store.memories()[0].id).toBe("m1");
});

function desktop(done: string[] = []) {
  const store = createAppStore(false);
  store.locale.set("en");
  const prompts: string[] = [];
  const started: string[] = [];
  const ctx = {
    ...workOf(done),
    store,
    keepDeletedSession: () => undefined,
    sendPrompt: (text: string) => void prompts.push(text),
    abortTurn: () => undefined,
    ensureMessagesLoaded: async () => true,
    setPermissionMode: () => undefined,
    startLocalModel: (spec: { id: string }) => void started.push(spec.id),
    activateCloudModel: () => undefined,
  };
  const send = async (text: string) => {
    dispatchRemoteCommand({ type: "prompt", sessionId: "s1", text }, ctx);
    await new Promise((r) => setTimeout(r, 0));
    return store.sessions().find((s) => s.id === "s1")?.messages ?? [];
  };
  return { store, ctx, prompts, started, send };
}

test("a phone's command for the computer itself does not run, and its thread says why", async () => {
  for (const { command, id, skillPrompt } of SLASH_COMMANDS) {
    if (id === "compact" || skillPrompt) continue;
    const { prompts, send } = desktop();
    const [asked, answer] = await send(` ${command.toUpperCase()} `);
    expect(prompts).toEqual([]);
    expect(asked.role).toBe("user");
    expect(answer.error).toBe(en.remote.commandOnComputer.replace("{{command}}", command));
  }
});

test("a phone may compact its thread and use skills, but a skill needs something to work on", async () => {
  const { prompts, send } = desktop();
  const allowed = ["/compact", "/review this code", "/voice is a word here", "/unknown"];
  for (const text of allowed) expect(await send(text)).toEqual([]);
  expect(prompts).toEqual(allowed);
  const [, answer] = await send("/review");
  expect(prompts).toEqual(allowed);
  expect(answer.error).toBe(en.remote.commandNeedsText.replace("{{command}}", "/review"));
});

test("a phone choosing a model that is gone changes nothing", () => {
  const { store, ctx, started } = desktop();
  store.autoRoute.set(true);
  store.routeTarget.set("cloud");
  for (const modelId of ["local:deleted-model", "cloud:gone:gpt", "cloud:openai:", "nonsense"]) {
    dispatchRemoteCommand({ type: "select_model", modelId }, ctx);
  }
  expect([store.autoRoute(), store.routeTarget(), started.length]).toEqual([true, "cloud", 0]);
});

test("a command refused below a running reply does not stand for that reply", async () => {
  const { store, send } = desktop();
  store.sessions.set([
    {
      id: "s1",
      title: "t",
      updatedAt: 1,
      messages: [
        { id: "u", role: "user", content: "hi" },
        { id: "a", role: "assistant", content: "running", modelName: "Opus" },
      ],
    },
  ]);
  expect((await send("/clear")).length).toBe(4);
  expect(lastReply(store.sessions()[0])?.id).toBe("a");
});

/** A computer where phones choose models and permissions, as the app wires it up. */
function limitedDesktop() {
  const { store, ctx } = desktop();
  store.routeTarget.set("cloud");
  const use = (baseUrl: string) => store.cloudConfig.set({ baseUrl, model: "m", apiKey: "" });
  const phone = {
    ...ctx,
    setPermissionMode: (mode: "ask" | "readonly" | "auto") => store.permissionMode.set(mode),
    activateCloudModel: (id: string) => use(CLOUD_PROVIDERS.find((p) => p.id === id)?.baseUrl ?? ""),
  };
  const choose = (provider: string) => {
    dispatchRemoteCommand({ type: "select_model", modelId: `cloud:${provider}:m` }, phone);
    return CLOUD_PROVIDERS.find((p) => p.baseUrl === store.cloudConfig().baseUrl)?.id;
  };
  const allow = (mode: "ask" | "readonly") => {
    dispatchRemoteCommand({ type: "set_permission", mode }, phone);
    return store.permissionMode();
  };
  choose("openai");
  return { store, choose, allow };
}

test("read-only set at the computer cannot be left from a phone, whatever it chooses", () => {
  const { store, choose, allow } = limitedDesktop();
  store.permissionMode.set("readonly");
  expect([choose("claude-cli"), allow("ask"), choose("claude-cli")]).toEqual(["openai", "readonly", "openai"]);
  // Asking for what is set already does not make it the phone's own
  expect([allow("readonly"), allow("ask")]).toEqual(["readonly", "readonly"]);
  store.pickCliMode("claude", "plan");
  expect(choose("claude-cli")).toBe("claude-cli");
});

test("a CLI that may only look is not swapped from a phone for a model that may act", () => {
  const { store, choose } = limitedDesktop();
  store.pickCliMode("claude", "plan");
  expect(choose("claude-cli")).toBe("claude-cli");
  expect([choose("agy-cli"), choose("openai")]).toEqual(["claude-cli", "claude-cli"]);
  store.pickCliMode("agy", "plan");
  expect(choose("agy-cli")).toBe("agy-cli");
  store.pickCliMode("agy", null);
  expect(choose("openai")).toBe("openai");
});

test("a phone may lift the read-only it set itself, and choose a CLI while nothing is limited", () => {
  const { choose, allow } = limitedDesktop();
  expect([allow("readonly"), allow("ask"), choose("claude-cli")]).toEqual(["readonly", "ask", "claude-cli"]);
});

test("a phone does not get past a CLI that may only look by setting read-only itself for a while", () => {
  const { store, choose, allow } = limitedDesktop();
  store.pickCliMode("claude", "plan");
  expect(choose("claude-cli")).toBe("claude-cli");
  expect([allow("readonly"), choose("openai")]).toEqual(["readonly", "claude-cli"]);
});

test("a phone's undo, commit, merge and discard run, and it is told what came of them", async () => {
  const done: string[] = [];
  const { store, ctx } = desktop(done);
  const reply = { sessionId: "s1", messageId: "m1" };
  dispatchRemoteCommand({ type: "undo_work", ...reply, path: "a.ts" }, ctx);
  dispatchRemoteCommand({ type: "commit_work", ...reply, message: "fix", branch: "main", opensPr: true }, ctx);
  await new Promise((r) => setTimeout(r, 0));
  expect(store.phoneReports().map((r) => [r.about, r.text])).toEqual([["m1", "undo"], ["m1", "commit"]]);
  dispatchRemoteCommand({ type: "merge_copy", sessionId: "s1" }, ctx);
  await new Promise((r) => setTimeout(r, 0));
  expect(store.phoneReports().at(-1)).toMatchObject({ about: "s1", text: "merged" });
  dispatchRemoteCommand({ type: "discard_copy", sessionId: "s1" }, ctx);
  dispatchRemoteCommand({ type: "list_terminal_sessions" }, ctx);
  dispatchRemoteCommand({ type: "open_terminal_session", sessionId: "terminal-claude-1" }, ctx);
  expect(done).toEqual([
    'undo "s1" "m1" "a.ts"',
    'commit "s1" "m1" {"type":"commit_work","sessionId":"s1","messageId":"m1","message":"fix","branch":"main","opensPr":true}',
    'merge "s1"',
    'discard "s1"',
    "list",
    'open "terminal-claude-1"',
  ]);
});

test("a phone that only asks what can be done with a reply again opens neither its thread nor its changes", async () => {
  const looks: string[] = [];
  const { store, ctx: base } = desktop([]);
  const look = async (sessionId: string, messageId: string) => void looks.push(`${sessionId} ${messageId}`);
  const ctx = { ...base, replyActions: { ...base.replyActions, look } };
  const reply = { sessionId: "s1", messageId: "m1" };
  dispatchRemoteCommand({ type: "load_work", ...reply, actionsOnly: true }, ctx);
  expect([looks, store.remoteThreadIds(), store.remoteOpenWorks()]).toEqual([["s1 m1"], [], []]);
  expect(store.remoteAskedActions()).toEqual([reply]);
  dispatchRemoteCommand({ type: "load_work", ...reply }, ctx);
  expect([store.remoteThreadIds(), store.remoteOpenWorks()]).toEqual([["s1"], [reply]]);
});

test("a computer that may only look does not change files for a phone", async () => {
  const done: string[] = [];
  const { store, ctx } = desktop(done);
  store.permissionMode.set("readonly");
  const reply = { sessionId: "s1", messageId: "m1" };
  dispatchRemoteCommand({ type: "undo_work", ...reply }, ctx);
  dispatchRemoteCommand({ type: "commit_work", ...reply, message: "fix", branch: "main", opensPr: false }, ctx);
  dispatchRemoteCommand({ type: "merge_copy", sessionId: "s1" }, ctx);
  dispatchRemoteCommand({ type: "discard_copy", sessionId: "s1" }, ctx);
  // Its program would answer from then on, by its own permissions
  dispatchRemoteCommand({ type: "open_terminal_session", sessionId: "terminal-claude-1" }, ctx);
  expect(done).toEqual([]);
  await new Promise((r) => setTimeout(r, 0));
  const refused = { text: en.remoteProblem.permissionLocked, isFailure: true };
  expect(store.phoneReports().map(({ text, isFailure }) => ({ text, isFailure }))).toEqual(Array(5).fill(refused));
});

test("a new conversation works in the folder the phone chose, if the computer offers it", () => {
  const { store, ctx } = desktop();
  const [one, two] = ["one", "two"].map((name) => `${os.homedir()}/${name}`);
  store.workspaceDir.set(one);
  store.sessions.update((list) => [{ ...list[0], id: "old", workspaceDir: two }, ...list]);
  const folderOf = (id: string, folder?: string) => {
    dispatchRemoteCommand({ type: "prompt", sessionId: id, text: "hi", folder }, ctx);
    return store.sessions().find((s) => s.id === id)?.workspaceDir;
  };
  expect(folderOf("p1", two)).toBe(two);
  expect(folderOf("p2", "/etc")).toBe(undefined);
  store.sessions.update((list) =>
    list.map((s) => (s.id === "p1" ? { ...s, messages: [{ id: "u", role: "user" as const, content: "hi" }] } : s)),
  );
  // It has begun, so it stays where it is
  expect(folderOf("p1", one)).toBe(two);
});
