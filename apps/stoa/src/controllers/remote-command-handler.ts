import { batch } from "nsh";
import type { RemoteIncomingCommand } from "../gateway";
import type { CloudProviderId } from "../inference/cloud-presets";
import type { ModelSpec } from "../inference/models";
import { withOpenThread, withOpenWork } from "../remote-sessions";
import { makeSession, type AppStore } from "../store/useAppStore";
import type { ImageAttachment } from "../types";

export interface RemoteCommandContext {
  store: AppStore;
  keepDeletedSession: (id: string) => void;
  sendPrompt: (text: string, sessionId?: string, images?: ImageAttachment[]) => void;
  abortActiveTurn: () => void;
  steerQueued?: (sessionId: string) => void;
  removeQueued?: (id: string) => void;
  ensureMessagesLoaded: (sessionId: string) => void;
  setPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  startLocalModel: (spec: ModelSpec) => void;
  activateCloudModel: (providerId: CloudProviderId, modelName: string) => void;
}

/**
 * Dispatches an authenticated E2EE command arriving from a paired mobile
 * companion over LAN or Cloudflare Relay into desktop store/controller actions.
 */
export function dispatchRemoteCommand(cmd: RemoteIncomingCommand, ctx: RemoteCommandContext): void {
  const { store } = ctx;
  switch (cmd.type) {
    case "prompt": {
      const { sessionId } = cmd;
      if (sessionId) ctx.keepDeletedSession(sessionId);
      batch(() => {
        if (sessionId && !store.sessions().some((s) => s.id === sessionId)) {
          store.sessions.update((list) => [{ ...makeSession(), id: sessionId }, ...list]);
        }
        if (sessionId) {
          store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
        }
      });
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
      ctx.ensureMessagesLoaded(cmd.sessionId);
      return;
    }
    case "load_work": {
      const { sessionId, messageId } = cmd;
      batch(() => {
        store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
        store.remoteOpenWorks.update((open) => withOpenWork(open, { sessionId, messageId }));
      });
      ctx.ensureMessagesLoaded(sessionId);
      return;
    }
    case "set_permission": {
      ctx.setPermissionMode(cmd.mode);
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
        batch(() => {
          store.autoRoute.set(false);
          if (spec) store.routeTarget.set("local");
        });
        if (spec) ctx.startLocalModel(spec);
      } else if (cmd.modelId.startsWith("cloud:")) {
        store.autoRoute.set(false);
        const rest = cmd.modelId.slice("cloud:".length);
        const idx = rest.indexOf(":");
        if (idx > 0) {
          const provId = rest.slice(0, idx) as CloudProviderId;
          const modelName = rest.slice(idx + 1);
          if (modelName) ctx.activateCloudModel(provId, modelName);
        }
      } else {
        store.autoRoute.set(false);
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
