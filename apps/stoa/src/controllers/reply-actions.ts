import type { WorkActions } from "@stoa/core/protocol";
import type { CommitRequest } from "../commit-request";
import { isFileUndone, undoFile } from "../components/task/ChangedFiles";
import { commits as gitCommits, type Commits } from "../harness/commit";
import { hasUndoableBackup, loadBackups } from "../harness/hitl";
import { tr } from "../i18n";
import type { AppStore } from "../store/useAppStore";
import { changedFiles } from "../task-state";
import type { ChatMessage, CommitDone, Session } from "../types";

/** What came of a request, for whoever asked. */
export interface Told {
  text: string;
  isFailure?: boolean;
}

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
  const failure = (...what: Parameters<typeof L>): Told => ({ text: L(...what), isFailure: true });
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

  const loadBackupsOf = (reply: ChatMessage) =>
    loadBackups(changedFiles(reply).flatMap((f) => f.writes.map((w) => w.id)));

  const offerFor = (reply: ChatMessage, folder: string) =>
    folder && !reply.filesElsewhere ? commits.offer(folder, changedFiles(reply).map((f) => f.path)) : Promise.resolve(null);

  /** Finds out what can be done with a reply's changes now. */
  async function look(sessionId: string, messageId: string): Promise<void> {
    const found = await find(sessionId, messageId);
    if (!found) return;
    const { reply, folder } = found;
    const [offer] = await Promise.all([offerFor(reply, folder).catch(() => null), loadBackupsOf(reply)]);
    const undone = changedFiles(reply).filter(isFileUndone).map((f) => f.path);
    const actions: WorkActions = {
      undoable: undoable(reply).map((f) => f.path),
      undone,
      offer,
      done: reply.commit ?? null,
    };
    store.workActions.update((all) => {
      const next = { ...all, [messageId]: actions };
      const keys = Object.keys(next);
      if (keys.length > 100) {
        for (const k of keys.slice(0, keys.length - 100)) delete next[k];
      }
      return next;
    });
  }

  const undoing = new Set<string>();

  /** Puts one file, or all of them, back as they were, and returns what to tell the user. */
  async function undo(sessionId: string, messageId: string, path?: string): Promise<Told> {
    const lockKey = `${messageId}:${path ?? "*"}`;
    if (
      undoing.has(lockKey) ||
      (path !== undefined && undoing.has(`${messageId}:*`)) ||
      (path === undefined && [...undoing].some((k) => k.startsWith(`${messageId}:`)))
    ) {
      return failure("commit.stillRunning");
    }
    undoing.add(lockKey);
    try {
      const found = await find(sessionId, messageId);
      if (found) await loadBackupsOf(found.reply);
      const files = (found ? undoable(found.reply) : []).filter((f) => path === undefined || f.path === path);
      let ok = 0;
      for (const file of files) if (await undoFile(file)) ok++;
      await look(sessionId, messageId).catch(() => undefined);
      if (files.length === 0) return failure("commit.nothingToUndo");
      const failed = files.length - ok;
      return failed > 0 ? failure("task.undoPartial", { ok, failed }) : { text: L("task.undone", { count: ok }) };
    } finally {
      undoing.delete(lockKey);
    }
  }

  const saveDone = (sessionId: string, messageId: string, commit: CommitDone) =>
    opts.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) => (m.id === messageId ? { ...m, commit } : m)),
    }));

  async function run(sessionId: string, messageId: string, wanted: CommitRequest): Promise<Told> {
    const found = await find(sessionId, messageId);
    if (!found) return failure("commit.nothing");
    const { reply, folder } = found;
    const reviewedOffer = store.workActions()[messageId]?.offer ?? null;
    const reviewedToken = wanted.indexToken ?? reviewedOffer?.indexToken;
    const offer = await offerFor(reply, folder);
    const earlier = reply.commit;
    /** Only its pull request is missing. */
    const committed = earlier?.prError && wanted.opensPr ? earlier : null;
    if (!offer && !committed) return failure("commit.nothing");
    if (offer && offer.branch !== wanted.branch) return failure("commit.branchChanged", { branch: offer.branch });
    if (opts.isFolderTaken(folder)) return failure("commit.folderBusy");
    const checkedOffer = offer && reviewedToken ? { ...offer, indexToken: reviewedToken } : offer;
    const done = checkedOffer
      ? await commits.commit(folder, checkedOffer, wanted.message, wanted.opensPr && checkedOffer.isMain)
      : committed;
    if (!done) return failure("commit.nothing");
    saveDone(sessionId, messageId, { ...done, prError: undefined });
    if (!wanted.opensPr) return { text: L("commit.done", { hash: done.hash, branch: done.branch }) };
    try {
      const prUrl = await commits.openPr(folder, done.branch);
      saveDone(sessionId, messageId, { ...done, prUrl, prError: undefined });
      return { text: L("commit.prOpened") };
    } catch (err) {
      saveDone(sessionId, messageId, { ...done, prError: reasonOf(err) });
      return failure("commit.prFailed", { error: reasonOf(err) });
    }
  }

  /** Commits what the reply changed, and returns what to tell the user. */
  async function commit(sessionId: string, messageId: string, wanted: CommitRequest): Promise<Told> {
    if (committing.has(messageId)) return failure("commit.stillRunning");
    committing.add(messageId);
    try {
      return await run(sessionId, messageId, wanted);
    } catch (err) {
      return failure("commit.failed", { error: reasonOf(err) });
    } finally {
      committing.delete(messageId);
      await look(sessionId, messageId).catch(() => undefined);
    }
  }

  return { look, undo, commit };
}

export type ReplyActions = ReturnType<typeof createReplyActions>;
