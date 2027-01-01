import type { ShowNotice } from "../notice-duration";
import { batch } from "nsh";
import type { TerminalSession } from "@stoa/core/protocol";
import { type CliAgentId, isInsideHome } from "../cli-backend";
import { tr } from "../i18n";
import { safeHomedir } from "../platform";
import { markThreadsDeleted } from "../storage";
import { makeSession, type AppStore } from "../store/useAppStore";
import { terminalPrograms, type TerminalSource } from "../terminal-sessions";
import type { ChatMessage, Session } from "../types";
import { keepDeletedSession } from "./session-actions";
import type { Say } from "./work-copy-actions";

const MAX_LISTED = 200;
const MAX_MESSAGES = 200;
/** The program writes its last lines a little after the reply ended here. */
const SAME_TIME_MS = 60_000;
/** Whoever used it this recently may still have it open. */
const STILL_OPEN_MS = 5 * 60_000;

/** When a thread last changed, a long reply included. */
function lastChange(s: Session): number {
  const reply = s.messages.at(-1);
  const ended = (reply?.startedAt ?? 0) + (reply?.metrics?.turnMs ?? reply?.metrics?.wallMs ?? 0);
  return Math.max(s.updatedAt ?? 0, ended);
}

const requestsOf = (messages: readonly ChatMessage[]) =>
  messages.flatMap((m, at) => (m.role === "user" ? [{ at, text: m.content.trim() }] : []));

/**
 * What `read` has after the last request that both know; null when that cannot be told. The same
 * words may be asked more than once ("continue"), so the requests before them have to match too.
 */
export function newerMessages(known: readonly ChatMessage[], read: readonly ChatMessage[]): ChatMessage[] | null {
  const mine = requestsOf(known).map((r) => r.text);
  const theirs = requestsOf(read);
  /** How many requests in a row are the same, counted back from this one; more when all of both are. */
  const matching = (end: number): number => {
    let n = 0;
    while (n < mine.length && n <= end && mine[mine.length - 1 - n] === theirs[end - n].text) n++;
    return n === mine.length && n === end + 1 ? n + 1 : n;
  };
  const scores = theirs.map((_, i) => matching(i));
  const best = Math.max(0, ...scores);
  const end = scores.indexOf(best);
  if (best === 0 || scores.lastIndexOf(best) !== end) return null;
  const next = theirs[end + 1];
  return next ? read.slice(next.at) : [];
}

/** Lists the conversations held with command-line programs in the terminal, and goes on with them here. */
export function createTerminalSessions(opts: {
  store: AppStore;
  showNotice: ShowNotice;
  ensureMessagesLoaded: (id: string) => Promise<boolean>;
  /** Makes the program the one that answers. */
  useProgram: (agent: CliAgentId) => void;
  programs?: typeof terminalPrograms;
  homeDir?: string;
}) {
  const { store, programs = terminalPrograms, homeDir = safeHomedir() } = opts;
  const L = (key: Parameters<typeof tr>[1], params?: Record<string, string | number>) => tr(store.locale(), key, params);
  let sources = new Map<string, TerminalSource>();
  let listing: Promise<void> | null = null;
  const opening = new Map<string, Promise<boolean>>();

  /** The thread a conversation already is; one that went on in the terminal is listed under it again. */
  const threadOf = (source: TerminalSource): Session | undefined =>
    store.sessions().find((s) => s.cliSessionIds?.[source.agent] === source.cliSessionId || s.id === source.id);

  function listed(found: TerminalSource[]): TerminalSource[] {
    if (!homeDir) return [];
    return found
      .filter((s) => isInsideHome(s.folder, homeDir) && !s.folder.startsWith(`${homeDir}/.stoa/`))
      .flatMap((s) => {
        const thread = threadOf(s);
        if (!thread) return [s];
        return s.updatedAt > lastChange(thread) + SAME_TIME_MS ? [{ ...s, id: thread.id }] : [];
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_LISTED);
  }

  async function readList(): Promise<void> {
    store.terminalSessions.update((now) => ({ ...now, state: "loading" }));
    const lists = await Promise.all(
      store.readyClis().map((cli) => programs.list(cli.id, cli.label.replace(/ CLI\b.*$/, "")).catch(() => "failed" as const)),
    );
    const found = listed(lists.flatMap((l) => (Array.isArray(l) ? l : [])));
    sources = new Map(found.map((s) => [s.id, s]));
    const list = found.map(
      ({ id, program, title, folder, updatedAt }): TerminalSession => ({ id, program, title, folder, updatedAt }),
    );
    store.terminalSessions.set({ state: list.length === 0 && lists.includes("failed") ? "failed" : "ready", list });
  }

  const refresh = (): Promise<void> => {
    listing ??= readList().finally(() => {
      listing = null;
    });
    return listing;
  };

  function add(source: TerminalSource, read: ChatMessage[], say: Say): void {
    const messages = read.slice(-MAX_MESSAGES);
    const thread: Session = {
      ...makeSession(source.title),
      id: source.id,
      messages,
      workspaceDir: source.folder,
      cliSessionIds: { [source.agent]: source.cliSessionId },
      cliSyncedIds: { [source.agent]: messages.at(-1)?.id },
    };
    // Deleted before, it would not be saved
    markThreadsDeleted([source.id], false);
    store.sessions.update((list) => [thread, ...list]);
    if (read.length > messages.length) say(L("terminal.onlyNewest", { count: messages.length }));
    else if (Date.now() - source.updatedAt < STILL_OPEN_MS) say(L("terminal.maybeOpen"));
  }

  async function goOn(source: TerminalSource, thread: Session, say: Say): Promise<void> {
    if (store.runningIds().includes(thread.id) || !(await opts.ensureMessagesLoaded(thread.id))) return;
    const read = await programs.read(source);
    const known = store.sessions().find((s) => s.id === thread.id);
    // Answered here meanwhile, it is no longer the conversation that was read
    if (!known || store.runningIds().includes(thread.id)) return;
    programs.forget(source.cliSessionId);
    const newer = newerMessages(known.messages, read);
    if (newer === null) say(L("terminal.wentOn"));
    const cliSyncedIds = newer?.length ? { [source.agent]: newer.at(-1)?.id } : {};
    store.sessions.update((list) =>
      list.map((s) =>
        s.id === thread.id
          ? {
              ...s,
              messages: newer?.length ? [...s.messages, ...newer] : s.messages,
              // Otherwise it would be listed as gone on again
              updatedAt: Math.max(Date.now(), source.updatedAt),
              cliSessionIds: { ...s.cliSessionIds, [source.agent]: source.cliSessionId },
              cliSyncedIds: { ...s.cliSyncedIds, ...cliSyncedIds },
            }
          : s,
      ),
    );
  }

  async function read(id: string, say: Say): Promise<boolean> {
    keepDeletedSession(id);
    const source = sources.get(id);
    if (!source) {
      const isThere = store.sessions().some((s) => s.id === id);
      if (!isThere) say(L("terminal.gone"), true);
      return isThere;
    }
    try {
      const thread = threadOf(source);
      if (thread) await goOn(source, thread, say);
      else {
        const messages = await programs.read(source);
        if (messages.length === 0) throw new Error(L("terminal.empty"));
        add(source, messages, say);
      }
    } catch (err) {
      say(L("terminal.failed", { error: err instanceof Error ? err.message : String(err) }), true);
      return false;
    }
    batch(() => {
      opts.useProgram(source.agent);
      store.terminalSessions.update((now) => ({ ...now, list: now.list.filter((s) => s.id !== id) }));
    });
    sources.delete(id);
    return true;
  }

  return {
    refresh,
    /** The program that goes on with a listed conversation. */
    agentOf: (id: string): CliAgentId | null => sources.get(id)?.agent ?? null,
    /** Makes the conversation a thread, or brings its thread up to date; whether there is one then. */
    open: (id: string, say: Say = opts.showNotice): Promise<boolean> => {
      const running = opening.get(id) ?? read(id, say).finally(() => opening.delete(id));
      opening.set(id, running);
      return running;
    },
  };
}
