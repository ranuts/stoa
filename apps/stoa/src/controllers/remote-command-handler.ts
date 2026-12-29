import { batch } from "nsh";
import { createPromptMemory } from "@stoa/core/protocol";
import { parseCliBaseUrl } from "../cli-backend";
import type { RemoteIncomingCommand } from "../gateway";
import { CLOUD_PROVIDERS, type CloudProviderId } from "../inference/cloud-presets";
import type { ModelSpec } from "../inference/models";
import { phoneCommandProblem } from "../remote-client";
import { withOpenThread, withOpenWork } from "../remote-sessions";
import { makeSession, nextId, type AppStore } from "../store/useAppStore";
import { isReadonlyLocked, mayPhoneChoose } from "./phone-limits";
import type { ImageAttachment } from "../types";

export interface RemoteCommandContext {
  store: AppStore;
  keepDeletedSession: (id: string) => void;
  sendPrompt: (text: string, sessionId?: string, images?: ImageAttachment[]) => void;
  abortActiveTurn: () => void;
  steerQueued?: (sessionId: string) => void;
  removeQueued?: (id: string) => void;
  /** Resolves with whether the thread could be read. */
  ensureMessagesLoaded: (sessionId: string) => Promise<boolean>;
  setPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  startLocalModel: (spec: ModelSpec) => void;
  activateCloudModel: (providerId: CloudProviderId, modelName: string) => void;
}

const takenPrompts = createPromptMemory();

/** Shows a phone's prompt in its thread with the reason why it did not run: the thread is what the phone sees. */
async function refusePrompt(
  ctx: RemoteCommandContext,
  sessionId: string,
  content: string,
  images: ImageAttachment[] | undefined,
  error: string,
): Promise<void> {
  if (!(await ctx.ensureMessagesLoaded(sessionId))) return;
  ctx.store.sessions.update((list) =>
    list.map((s) =>
      s.id === sessionId
        ? {
            ...s,
            title: s.messages.length === 0 ? content.trim().slice(0, 32) : s.title,
            updatedAt: Date.now(),
            messages: [
              ...s.messages,
              { id: nextId("msg"), role: "user", content, images },
              { id: nextId("msg"), role: "assistant", content: "", error },
            ],
          }
        : s,
    ),
  );
}

/**
 * Dispatches an authenticated E2EE command arriving from a paired mobile
 * companion over LAN or Cloudflare Relay into desktop store/controller actions.
 */
export function dispatchRemoteCommand(cmd: RemoteIncomingCommand, ctx: RemoteCommandContext): void {
  const { store } = ctx;
  switch (cmd.type) {
    case "prompt": {
      const { sessionId, requestId } = cmd;
      if (requestId) {
        if (takenPrompts.has(requestId)) return;
        takenPrompts.add(requestId);
      }
      if (sessionId) ctx.keepDeletedSession(sessionId);
      batch(() => {
        if (sessionId && !store.sessions().some((s) => s.id === sessionId)) {
          store.sessions.update((list) => [{ ...makeSession(), id: sessionId }, ...list]);
        }
        if (sessionId) {
          store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
        }
      });
      const problem = phoneCommandProblem(cmd.text, store.customSkills(), store.locale());
      if (problem) {
        void refusePrompt(ctx, sessionId ?? store.activeSession().id, cmd.text, cmd.images, problem);
        return;
      }
      ctx.sendPrompt(cmd.text, cmd.sessionId, cmd.images ?? []);
      return;
    }
    case "approval": {
      const pending = store.pendingApproval();
      if (pending?.id === cmd.approvalId) {
        pending.resolve({ decision: cmd.decision, feedback: cmd.feedback });
      }
      return;
    }
    case "answer": {
      const pending = store.pendingAskUser();
      if (pending?.id === cmd.questionId) pending.resolve(cmd.text);
      return;
    }
    case "abort": {
      if (!cmd.sessionId || cmd.sessionId === store.generatingSessionId()) {
        ctx.abortActiveTurn();
      }
      return;
    }
    case "steer_queued": {
      ctx.steerQueued?.(cmd.sessionId);
      return;
    }
    case "remove_queued": {
      ctx.removeQueued?.(cmd.id);
      return;
    }
    case "load_session": {
      store.remoteThreadIds.update((ids) => withOpenThread(ids, cmd.sessionId));
      void ctx.ensureMessagesLoaded(cmd.sessionId);
      return;
    }
    case "load_work": {
      const { sessionId, messageId } = cmd;
      batch(() => {
        store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
        store.remoteOpenWorks.update((open) => withOpenWork(open, { sessionId, messageId }));
      });
      void ctx.ensureMessagesLoaded(sessionId);
      return;
    }
    case "set_permission": {
      if (cmd.mode === "ask" && isReadonlyLocked(store)) return;
      if (cmd.mode === store.permissionMode()) return;
      ctx.setPermissionMode(cmd.mode);
      store.isReadonlyFromPhone.set(cmd.mode === "readonly");
      return;
    }
    case "set_auto_route": {
      store.autoRoute.set(cmd.enabled);
      return;
    }
    case "set_turn_options": {
      batch(() => {
        if (typeof cmd.webSearchEnabled === "boolean") {
          store.webSearchEnabled.set(cmd.webSearchEnabled);
        }
        if (typeof cmd.enableThinking === "boolean") {
          store.enableThinking.set(cmd.enableThinking);
        }
      });
      return;
    }
    case "select_model": {
      if (cmd.modelId.startsWith("local:")) {
        const targetId = cmd.modelId.slice("local:".length);
        const spec = store.allModels().find((m) => m.id === targetId);
        if (!spec || !mayPhoneChoose(store, null)) return;
        batch(() => {
          store.autoRoute.set(false);
          store.routeTarget.set("local");
        });
        ctx.startLocalModel(spec);
      } else if (cmd.modelId.startsWith("cloud:")) {
        const rest = cmd.modelId.slice("cloud:".length);
        const idx = rest.indexOf(":");
        if (idx > 0) {
          const provId = rest.slice(0, idx) as CloudProviderId;
          const modelName = rest.slice(idx + 1);
          const provider = CLOUD_PROVIDERS.find((p) => p.id === provId);
          if (!modelName || !provider) return;
          if (!mayPhoneChoose(store, parseCliBaseUrl(provider.baseUrl))) return;
          store.autoRoute.set(false);
          ctx.activateCloudModel(provId, modelName);
        }
      }
      return;
    }
    case "add_memory": {
      store.memories.update((list) => {
        const norm = cmd.content.trim().toLowerCase();
        if (list.some((m) => m.id === cmd.id || m.content.trim().toLowerCase() === norm)) {
          return list;
        }
        return [
          {
            id: cmd.id,
            content: cmd.content,
            enabled: true,
            createdAt: cmd.createdAt,
            scope: cmd.scope,
          },
          ...list,
        ].slice(0, 200);
      });
      return;
    }
  }
}
