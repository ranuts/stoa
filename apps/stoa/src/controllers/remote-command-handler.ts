import { batch } from "nsh";
import { createPromptMemory } from "@stoa/core/protocol";
import { type CliAgentId, parseCliBaseUrl } from "../cli-backend";
import type { RemoteIncomingCommand } from "../gateway";
import { CLOUD_PROVIDERS, type CloudProviderId } from "../inference/cloud-presets";
import type { ModelSpec } from "../inference/models";
import { tr } from "../i18n";
import { phoneCommandProblem } from "../remote-client";
import { withOpenThread, withOpenWork } from "../remote-sessions";
import { makeSession, nextId, type AppStore } from "../store/useAppStore";
import { isPhoneFolder, isReadonlyLocked, mayPhoneChoose } from "./phone-limits";
import type { ReplyActions } from "./reply-actions";
import { inFolder } from "./session-actions";
import type { Told } from "./reply-actions";
import type { Say } from "./work-copy-actions";
import type { ImageAttachment, Session } from "../types";

export interface RemoteCommandContext {
  store: AppStore;
  keepDeletedSession: (id: string) => void;
  sendPrompt: (text: string, sessionId?: string, images?: ImageAttachment[]) => void;
  abortTurn: (sessionId: string) => void;
  steerQueued?: (sessionId: string) => void;
  removeQueued?: (id: string) => void;
  /** Resolves with whether the thread could be read. */
  ensureMessagesLoaded: (sessionId: string) => Promise<boolean>;
  setPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  startLocalModel: (spec: ModelSpec) => void;
  activateCloudModel: (providerId: CloudProviderId, modelName: string) => void;
  replyActions: ReplyActions;
  mergeCopy: (sessionId: string, say: Say) => Promise<void>;
  discardCopy: (sessionId: string, say: Say) => Promise<void>;
  terminal: {
    refresh: () => Promise<void>;
    agentOf: (id: string) => CliAgentId | null;
    open: (id: string, say: Say) => Promise<boolean>;
  };
}

/** Several may come within one state that the phone gets. */
const MAX_REPORTS = 8;

const takenPrompts = createPromptMemory();
const takenWriteRequests = createPromptMemory();

function claimWriteRequest(type: string, requestId?: string): boolean {
  if (!requestId) return true;
  const key = `${type}:${requestId}`;
  if (takenWriteRequests.has(key)) return false;
  takenWriteRequests.add(key);
  return true;
}

/** Nothing was asked in it yet, so its folder can still be chosen. */
const isBlank = (s: Session) => s.messagesLoaded !== false && s.messages.length === 0 && !s.workCopy;

/** What `work` says last. */
async function lastSaid(work: (say: Say) => Promise<unknown>): Promise<Told> {
  let said: Told = { text: "" };
  await work((text, isFailure) => {
    said = { text, isFailure };
  });
  return said;
}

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
  /** Every request gets a report, an empty one when there is nothing to say: the phone waits for it. */
  const report = (about: string, work: Promise<Told>): void =>
    void work
      .catch((err): Told => ({ text: err instanceof Error ? err.message : String(err), isFailure: true }))
      .then((told) =>
        store.phoneReports.update((list) => [...list, { id: nextId("report"), about, ...told }].slice(-MAX_REPORTS)),
      );
  const refused = async (): Promise<Told> => ({
    text: tr(store.locale(), "remoteProblem.permissionLocked"),
    isFailure: true,
  });
  switch (cmd.type) {
    case "prompt": {
      const { sessionId, requestId } = cmd;
      if (requestId) {
        if (takenPrompts.has(requestId)) return;
        takenPrompts.add(requestId);
      }
      if (sessionId) ctx.keepDeletedSession(sessionId);
      const { folder } = cmd;
      const isFolderGone = folder !== undefined && !isPhoneFolder(store, folder);
      const isNew = !store.sessions().some((s) => s.id === sessionId && !isBlank(s));
      batch(() => {
        if (sessionId && !store.sessions().some((s) => s.id === sessionId)) {
          store.sessions.update((list) => [{ ...makeSession(), id: sessionId }, ...list]);
        }
        if (folder && !isFolderGone) {
          store.sessions.update((list) =>
            list.map((s) => (s.id === sessionId && isBlank(s) ? inFolder(s, folder) : s)),
          );
        }
        if (sessionId) {
          store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
        }
      });
      const problem =
        isFolderGone && isNew
          ? tr(store.locale(), "phoneFolder.gone")
          : phoneCommandProblem(cmd.text, store.customSkills(), store.locale());
      if (problem) {
        void refusePrompt(ctx, sessionId ?? store.activeSession().id, cmd.text, cmd.images, problem);
        return;
      }
      ctx.sendPrompt(cmd.text, cmd.sessionId, cmd.images ?? []);
      return;
    }
    case "approval": {
      if (!claimWriteRequest(cmd.type, cmd.requestId)) return;
      const pending = store.approvals().find((a) => a.id === cmd.approvalId);
      if (pending) {
        pending.resolve({ decision: cmd.decision, feedback: cmd.feedback });
      }
      return;
    }
    case "answer": {
      if (!claimWriteRequest(cmd.type, cmd.requestId)) return;
      const question = store.questions().find((q) => q.id === cmd.questionId);
      if (question) question.resolve(cmd.text);
      else if (cmd.sessionId)
        dispatchRemoteCommand(
          { type: "prompt", text: cmd.text, sessionId: cmd.sessionId, requestId: cmd.requestId },
          ctx,
        );
      return;
    }
    case "abort": {
      const id = cmd.sessionId || store.runningIds()[0];
      if (id) ctx.abortTurn(id);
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
      if (cmd.actionsOnly) {
        store.remoteAskedActions.update((asked) => withOpenWork(asked, { sessionId, messageId }));
      } else {
        batch(() => {
          store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
          store.remoteOpenWorks.update((open) => withOpenWork(open, { sessionId, messageId }));
        });
      }
      void ctx.replyActions.look(sessionId, messageId);
      return;
    }
    case "undo_work":
    case "commit_work": {
      if (!claimWriteRequest(cmd.type, cmd.requestId)) return;
      const { sessionId, messageId } = cmd;
      if (isReadonlyLocked(store)) {
        report(messageId, refused());
        return;
      }
      const work =
        cmd.type === "undo_work"
          ? ctx.replyActions.undo(sessionId, messageId, cmd.path)
          : ctx.replyActions.commit(sessionId, messageId, cmd);
      report(
        messageId,
        work.finally(() =>
          // It is sent once more: the phone shows what is left to do
          store.remoteOpenWorks.update((open) => withOpenWork(open, { sessionId, messageId })),
        ),
      );
      return;
    }
    case "merge_copy":
    case "discard_copy": {
      if (!claimWriteRequest(cmd.type, cmd.requestId)) return;
      const { sessionId } = cmd;
      const run = cmd.type === "merge_copy" ? ctx.mergeCopy : ctx.discardCopy;
      report(sessionId, isReadonlyLocked(store) ? refused() : lastSaid((say) => run(sessionId, say)));
      return;
    }
    case "list_terminal_sessions": {
      store.isTerminalListWanted.set(true);
      void ctx.terminal.refresh();
      return;
    }
    case "open_terminal_session": {
      const { sessionId } = cmd;
      const agent = ctx.terminal.agentOf(sessionId);
      // Its program answers from then on, which may do more than the computer allows a phone
      if (agent && !mayPhoneChoose(store, agent)) {
        report(sessionId, refused());
        return;
      }
      report(
        sessionId,
        lastSaid(async (say) => {
          if (await ctx.terminal.open(sessionId, say)) {
            store.remoteThreadIds.update((ids) => withOpenThread(ids, sessionId));
          }
        }),
      );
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
          store.reasoningEffort.set(cmd.enableThinking ? "high" : "none");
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
