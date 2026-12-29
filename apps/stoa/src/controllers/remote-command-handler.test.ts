import { lastReply } from "../task-state";
import { expect, test } from "nsh/test";
import en from "../../locales/en.json";
import { SLASH_COMMANDS } from "../commands";
import { createAppStore } from "../store/useAppStore";
import { dispatchRemoteCommand } from "./remote-command-handler";
import type { ApprovalOutcome } from "../harness";
import type { ImageAttachment } from "../types";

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
  let aborted = 0;

  const ctx = {
    store,
    keepDeletedSession: (id: string) => kept.push(id),
    sendPrompt: (text: string, sid?: string, images?: ImageAttachment[]) =>
      prompts.push({ text, sid, images }),
    abortActiveTurn: () => {
      aborted++;
    },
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

  // 2. Approval only resolves matching approvalId
  let resolvedApproval: ApprovalOutcome | null = null;
  store.pendingApproval.set({
    id: "apr-1",
    req: {
      toolName: "run_shell",
      summary: "Run command",
      detail: "ls",
      riskLevel: "normal",
    },
    resolve: (out) => {
      resolvedApproval = out;
    },
  });
  dispatchRemoteCommand({ type: "approval", approvalId: "wrong-id", decision: "allow-once" }, ctx);
  expect(resolvedApproval).toBeNull();
  dispatchRemoteCommand(
    { type: "approval", approvalId: "apr-1", decision: "deny", feedback: "not now" },
    ctx,
  );
  expect(resolvedApproval).toEqual({ decision: "deny", feedback: "not now" });

  // 3. Abort respects generatingSessionId; steer & remove queued forward cleanly
  store.generatingSessionId.set("remote-s1");
  dispatchRemoteCommand({ type: "abort", sessionId: "other-session" }, ctx);
  expect(aborted).toBe(0);
  dispatchRemoteCommand({ type: "abort", sessionId: "remote-s1" }, ctx);
  expect(aborted).toBe(1);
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

function desktop() {
  const store = createAppStore(false);
  store.locale.set("en");
  const prompts: string[] = [];
  const started: string[] = [];
  const ctx = {
    store,
    keepDeletedSession: () => undefined,
    sendPrompt: (text: string) => void prompts.push(text),
    abortActiveTurn: () => undefined,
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
