import { expect, test } from "nsh/test";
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
    ensureMessagesLoaded: (sid: string) => loaded.push(sid),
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
