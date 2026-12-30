import { acpUserText, normalizeAcpSessionUpdate, type TerminalSession } from "@stoa/core/protocol";
import { forgetAcpSession, withAcpClient } from "./acp-client";
import { acpSpecOf, type CliAgentId } from "./cli-backend";
import { nextId } from "./store/useAppStore";
import { changedFiles } from "./task-state";
import type { ChatMessage, ToolCallRecord } from "./types";

/** A conversation with where to read it. */
export interface TerminalSource extends TerminalSession {
  agent: CliAgentId;
  /** The program's own name for it. */
  cliSessionId: string;
}

const MAX_TITLE_CHARS = 120;
/** The id becomes part of a file's name. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,90}$/;

/** Puts together the messages of an old conversation from the updates in which a program repeats it. */
export function createReplay(modelName: string) {
  let messages: ChatMessage[] = [];
  let lastUserPart = "";
  let isAfterStep = false;

  const changeLast = (change: (m: ChatMessage) => Partial<ChatMessage>) => {
    const last = messages.at(-1);
    const reply: ChatMessage = last?.role === "assistant" ? last : { id: nextId("msg"), role: "assistant", content: "", modelName };
    const before = last === reply ? messages.slice(0, -1) : messages;
    messages = [...before, { ...reply, ...change(reply) }];
  };

  const withStep = (steps: ToolCallRecord[], step: ToolCallRecord): ToolCallRecord[] => {
    const at = steps.findIndex((s) => s.id === step.id);
    if (at < 0) return [...steps, step];
    const known = steps[at];
    const merged: ToolCallRecord = {
      ...known,
      name: step.name === "tool" ? known.name : step.name,
      args: step.args === "{}" ? known.args : step.args,
      result: step.result ?? known.result,
      status: step.status,
      edits: step.edits ?? known.edits,
    };
    return steps.map((s, i) => (i === at ? merged : s));
  };

  return {
    add(update: Record<string, unknown>): void {
      if (update.sessionUpdate === "user_message_chunk") {
        const text = acpUserText(update);
        if (!text.trim()) return;
        const part = typeof update.messageId === "string" ? update.messageId : "";
        const last = messages.at(-1);
        if (last?.role === "user" && part && part === lastUserPart) {
          messages = [...messages.slice(0, -1), { ...last, content: `${last.content}\n${text}` }];
        } else messages = [...messages, { id: nextId("msg"), role: "user", content: text }];
        lastUserPart = part;
        return;
      }
      const event = normalizeAcpSessionUpdate(update);
      if (event?.kind === "content") {
        const gap = isAfterStep ? "\n\n" : "";
        changeLast((m) => ({ content: m.content ? `${m.content}${gap}${event.text}` : event.text }));
        isAfterStep = false;
      } else if (event?.kind === "tool") {
        const { id, name, args, phase, result, edits } = event.tool;
        const status = phase === "failed" ? "error" : phase === "complete" ? "done" : "running";
        changeLast((m) => ({ toolCalls: withStep(m.toolCalls ?? [], { id, name, args, result, status, edits }) }));
        isAfterStep = true;
      }
    },
    /** What was still running when the conversation was left has no result to wait for. */
    messages: (): ChatMessage[] =>
      messages.map((m) => {
        if (!m.toolCalls) return m;
        const toolCalls = m.toolCalls.map((c) => (c.status === "running" ? { ...c, status: "error" as const } : c));
        const deliverables = changedFiles({ toolCalls }).map((f) => ({
          path: f.path,
          action: "edited" as const,
          toolCallId: f.writes[f.writes.length - 1].id,
          timestamp: 0,
        }));
        return { ...m, toolCalls, ...(deliverables.length > 0 ? { deliverables } : {}) };
      }),
  };
}

export interface TerminalPrograms {
  /** Null when the program cannot list its conversations. */
  list: (agent: CliAgentId, program: string) => Promise<TerminalSource[] | null>;
  read: (source: TerminalSource) => Promise<ChatMessage[]>;
  /** The conversation went on elsewhere, so whoever knows it here has to read it again. */
  forget: (cliSessionId: string) => void;
}

export const terminalPrograms: TerminalPrograms = {
  list: async (agent, program) => {
    const spec = await acpSpecOf(agent);
    if (!spec) return null;
    const sessions = await withAcpClient(spec, (client) => client.listSessions());
    return (
      sessions?.flatMap(({ sessionId, cwd, title, updatedAt }) =>
        SAFE_ID.test(sessionId)
          ? [
              {
                id: `terminal-${agent}-${sessionId}`,
                agent,
                cliSessionId: sessionId,
                program,
                title: (title ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS),
                folder: cwd,
                updatedAt: Date.parse(updatedAt ?? "") || 0,
              },
            ]
          : [],
      ) ?? null
    );
  },
  read: async ({ agent, cliSessionId, folder, program }) => {
    const spec = await acpSpecOf(agent, folder);
    if (!spec) throw new Error(`${program} is not installed`);
    const replay = createReplay(program);
    await withAcpClient(spec, (client) => client.replaySession(cliSessionId, folder, replay.add));
    return replay.messages();
  },
  forget: forgetAcpSession,
};
