import type { WorkActions } from "@stoa/core/protocol";
import type { CommitRequest } from "../commit-request";
import { undoFile } from "../components/task/ChangedFiles";
import { commits as gitCommits, type Commits } from "../harness/commit";
import { hasUndoableBackup } from "../harness/hitl";
import { tr } from "../i18n";
import type { AppStore } from "../store/useAppStore";
import { changedFiles } from "../task-state";
import type { ChatMessage, CommitDone, Session } from "../types";

/** Undoes and commits what a reply changed, for the window as well as for a phone. */
export function createReplyActions(opts: {
  store: AppStore;
  ensureMessagesLoaded: (id: string) => Promise<boolean>;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  /** Whether a reply changes files in there. */
  isFolderTaken: (folder: string) => boolean;
  commits?: Commits;
}) {
  const { store, commits = gitCommits } = opts;
  const L = (key: Parameters<typeof tr>[1], params?: Record<string, string | number>) => tr(store.locale(), key, params);
  const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
  const committing = new Set<string>();

  async function find(sessionId: string, messageId: string): Promise<{ reply: ChatMessage; folder: string } | null> {
    if (!(await opts.ensureMessagesLoaded(sessionId))) return null;
    const session = store.sessions().find((s) => s.id === sessionId);
    const reply = session?.messages.find((m) => m.id === messageId);
    // What is in a separate copy is merged first
    const folder = session?.workCopy ? "" : (session?.workspaceDir ?? store.workspaceDir());
    return reply ? { reply, folder } : null;
  }

  const undoable = (reply: ChatMessage) =>
    reply.filesElsewhere ? [] : changedFiles(reply).filter((f) => f.writes.some((w) => hasUndoableBackup(w.id)));

  const offerFor = (reply: ChatMessage, folder: string) =>
    folder && !reply.filesElsewhere ? commits.offer(folder, changedFiles(reply).map((f) => f.path)) : Promise.resolve(null);

  /** Finds out what can be done with a reply's changes now. */
  async function look(sessionId: string, messageId: string): Promise<void> {
    const found = await find(sessionId, messageId);
    if (!found) return;
    const { reply, folder } = found;
    const offer = await offerFor(reply, folder).catch(() => null);
    const actions: WorkActions = { undoable: undoable(reply).map((f) => f.path), offer, done: reply.commit ?? null };
    store.workActions.update((all) => ({ ...all, [messageId]: actions }));
  }

  /** Puts one file, or all of them, back as they were, and returns what to tell the user. */
  async function undo(sessionId: string, messageId: string, path?: string): Promise<string> {
    const found = await find(sessionId, messageId);
    const files = (found ? undoable(found.reply) : []).filter((f) => path === undefined || f.path === path);
    let ok = 0;
    for (const file of files) if (await undoFile(file)) ok++;
    await look(sessionId, messageId);
    if (files.length === 0) return L("commit.nothingToUndo");
    return ok < files.length ? L("task.undoPartial", { ok, failed: files.length - ok }) : L("task.undone", { count: ok });
  }

  const saveDone = (sessionId: string, messageId: string, commit: CommitDone) =>
    opts.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) => (m.id === messageId ? { ...m, commit } : m)),
    }));

  async function run(sessionId: string, messageId: string, wanted: CommitRequest): Promise<string> {
    const found = await find(sessionId, messageId);
    if (!found) return L("commit.nothing");
    const { reply, folder } = found;
    const offer = await offerFor(reply, folder);
    const earlier = reply.commit;
    /** Only its pull request is missing. */
    const committed = earlier?.prError && wanted.opensPr ? earlier : null;
    if (!offer && !committed) return L("commit.nothing");
    if (offer && offer.branch !== wanted.branch) return L("commit.branchChanged", { branch: offer.branch });
    if (opts.isFolderTaken(folder)) return L("commit.folderBusy");
    const done = offer
      ? await commits.commit(folder, offer, wanted.message, wanted.opensPr && offer.isMain)
      : committed;
    if (!done) return L("commit.nothing");
    saveDone(sessionId, messageId, { ...done, prError: undefined });
    if (!wanted.opensPr) return L("commit.done", { hash: done.hash, branch: done.branch });
    try {
      const prUrl = await commits.openPr(folder, done.branch);
      saveDone(sessionId, messageId, { ...done, prUrl, prError: undefined });
      return L("commit.prOpened");
    } catch (err) {
      saveDone(sessionId, messageId, { ...done, prError: reasonOf(err) });
      return L("commit.prFailed", { error: reasonOf(err) });
    }
  }

  /** Commits what the reply changed, and returns what to tell the user. */
  async function commit(sessionId: string, messageId: string, wanted: CommitRequest): Promise<string> {
    if (committing.has(messageId)) return L("commit.stillRunning");
    committing.add(messageId);
    try {
      return await run(sessionId, messageId, wanted);
    } catch (err) {
      return L("commit.failed", { error: reasonOf(err) });
    } finally {
      committing.delete(messageId);
      await look(sessionId, messageId);
    }
  }

  return { look, undo, commit };
}

export type ReplyActions = ReturnType<typeof createReplyActions>;
