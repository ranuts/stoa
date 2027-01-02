import { normalizeFsPath, pathsOverlap } from "../platform";
import type { ShowNotice } from "../notice-duration";
import { folderInCopy, workCopies as gitCopies, type WorkCopies } from "../harness/work-copy";
import { dropBackupsIn, moveThreadBackups } from "../harness/hitl";
import { tr } from "../i18n";
import type { AppStore } from "../store/useAppStore";
import type { Session, WorkCopy } from "../types";
import { leaveCopy, withFolder } from "../work-copy-paths";

export interface WorkCopyHooks {
  store: AppStore;
  showNotice: ShowNotice;
  ownThread: (id: string) => Session | undefined;
  updateOwn: (id: string, fn: (s: Session) => Session) => void;
  ensureMessagesLoaded: (id: string) => Promise<boolean>;
  refreshWorkspaceFiles?: (dir: string) => Promise<void>;
  /** Whether a reply changes files in there. */
  isFolderTaken: (folder: string) => boolean;
  isAnswering: (sessionId: string) => boolean;
  /** A folder or a thread that something may wait for is free again. */
  onFree: () => void;
  workCopies?: WorkCopies;
}

/** Tells whoever asked for it what came of it: the window, or a phone. */
export type Say = ShowNotice;

const inFlightWorkCopyOps = new Map<string, Promise<void>>();

/** Waits for any active merge/discard operation on `threadId` before deleting its worktree. */
export async function waitForWorkCopyIdle(threadId: string): Promise<void> {
  const pending = inFlightWorkCopyOps.get(threadId);
  if (pending) await pending.catch(() => undefined);
}

/** The copies in which threads change files while another one works in the same folder. */
export function createWorkCopyActions(hooks: WorkCopyHooks) {
  const { store, showNotice, ownThread, updateOwn } = hooks;
  const git = hooks.workCopies ?? gitCopies;
  /** Threads whose copy is being merged or deleted, with the folder that changes meanwhile. */
  const busy = new Map<string, string>();
  const L = (key: Parameters<typeof tr>[1], params?: Record<string, string | number>) => tr(store.locale(), key, params);
  const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

  /** A program finds its earlier conversation only in the folder it had it in. */
  const setCopy = (id: string, workCopy: WorkCopy | undefined) =>
    updateOwn(id, (s) => ({ ...s, workCopy, cliSessionIds: undefined, cliSyncedIds: undefined }));

  /** Deletes the copy. The steps of the replies name files in it, which are those of the project from now on. */
  async function finish(id: string, copy: WorkCopy): Promise<void> {
    updateOwn(id, (s) => ({ ...s, messages: withFolder(s.messages, copy.root, copy.repo) }));
    setCopy(id, undefined);
    // Its folder may have been deleted by hand
    await git.removeWorkCopy(copy, id).catch(() => undefined);
  }

  /** The folder of the thread's copy; empty while it has one of another project. */
  async function copyOf(id: string, project: string): Promise<{ folder: string } | null> {
    const copy = ownThread(id)?.workCopy;
    if (!copy) return null;
    if (await git.isCopyThere(copy)) {
      return { folder: normalizeFsPath(copy.project) === normalizeFsPath(project) ? folderInCopy(copy) : "" };
    }
    setCopy(id, undefined);
    showNotice(L("workCopy.gone"), true);
    return null;
  }

  /** Makes a copy for the thread and returns its folder, or null when that is not possible. */
  async function make(id: string, folder: string): Promise<string | null> {
    try {
      const project = await git.projectOf(folder);
      if (!project) return null;
      const copy = await git.createWorkCopy(folder, project, id);
      if (!copy) return null;
      if (!ownThread(id)) {
        await git.removeWorkCopy(copy, id);
        return null;
      }
      setCopy(id, { ...copy, since: Date.now() });
      updateOwn(id, (s) => ({ ...s, workspaceDir: folder }));
      showNotice(L("workCopy.made"));
      return folderInCopy(copy);
    } catch (err) {
      showNotice(L("workCopy.makeFailed", { error: reasonOf(err) }), true);
      return null;
    }
  }

  /** The project whose files change with those of the folder: git's, or just the folder. */
  const rootOf = async (folder: string): Promise<string> =>
    (await git.projectOf(folder).catch(() => null))?.root ?? folder;

  /** Counts what a copy holds. With nothing to merge it may go any time, so its commits go on a branch. */
  async function lookInto(copy: WorkCopy): Promise<{ changed: number; ignored: string[] }> {
    const [{ length: changed }, ignored] = await Promise.all([git.changesInCopy(copy), git.ignoredInCopy(copy)]);
    const branch = changed === 0 ? await git.keepCommits(copy) : null;
    if (branch) showNotice(L("workCopy.commitsKept", { branch }));
    return { changed, ignored };
  }

  /** Counts what the copies hold when the app starts: it may have closed in the middle of a reply. */
  async function countAll(): Promise<void> {
    for (const { id, workCopy } of store.sessions()) {
      const isInUse = () => hooks.isAnswering(id) || busy.has(id);
      if (!workCopy || isInUse()) continue;
      const held = await lookInto(workCopy).catch(() => null);
      if (isInUse()) continue;
      updateOwn(id, (s) =>
        s.workCopy === workCopy
          ? { ...s, workCopy: { ...s.workCopy, changed: held?.changed, ignored: held?.ignored ?? s.workCopy.ignored } }
          : s,
      );
    }
  }

  /** While a reply works, nobody knows how many files there are. */
  function forgetCount(id: string): void {
    if (ownThread(id)?.workCopy?.changed === undefined) return;
    updateOwn(id, (s) => (s.workCopy ? { ...s, workCopy: { ...s.workCopy, changed: undefined } } : s));
  }

  /** After a reply: a copy in which nothing was made goes, and of any other the thread shows what there is. */
  async function settle(id: string): Promise<void> {
    const copy = ownThread(id)?.workCopy;
    if (!copy) return;
    try {
      const { changed, ignored } = await lookInto(copy);
      if (changed > 0 || ignored.length > 0) {
        updateOwn(id, (s) => (s.workCopy ? { ...s, workCopy: { ...s.workCopy, changed, ignored } } : s));
        return;
      }
      await finish(id, copy);
    } catch {
      // The copy stays, and merging says what is wrong with it
    }
  }

  /** Runs `work` while neither the thread nor its project may change otherwise. */
  async function whileFree(id: string, needsProject: boolean, say: Say, work: (copy: WorkCopy) => Promise<void>): Promise<void> {
    const copy = ownThread(id)?.workCopy;
    if (!copy || busy.has(id)) {
      say(L(copy ? "workCopy.projectBusy" : "workCopy.gone"), true);
      return;
    }
    if (hooks.isAnswering(id)) {
      say(L("workCopy.stillAnswering"), true);
      return;
    }
    if (
      needsProject &&
      (hooks.isFolderTaken(copy.repo) ||
        [...busy.values()].some((repo) => repo !== "" && pathsOverlap(repo, copy.repo)))
    ) {
      say(L("workCopy.projectBusy"), true);
      return;
    }
    busy.set(id, needsProject ? copy.repo : "");
    const run = (async () => {
      try {
        await work(copy);
      } catch (err) {
        say(L("workCopy.failed", { error: reasonOf(err) }), true);
      }
    })();
    const tracked = run.finally(() => {
      busy.delete(id);
      if (inFlightWorkCopyOps.get(id) === tracked) inFlightWorkCopyOps.delete(id);
      hooks.onFree();
    });
    inFlightWorkCopyOps.set(id, tracked);
    await tracked;
  }

  const merge = (id: string, say: Say = showNotice): Promise<void> =>
    whileFree(id, true, say, async (copy) => {
      if (!(await hooks.ensureMessagesLoaded(id))) throw new Error(L("notices.threadReadFailed"));
      const result = await git.mergeWorkCopy(copy, id);
      if (result.state === "unresolved") {
        say(L("workCopy.unresolved", { files: result.files.join(", ") }), true);
        return;
      }
      if (result.state === "conflict") {
        updateOwn(id, (s) => ({ ...s, workCopy: { ...result.copy, changed: s.workCopy?.changed } }));
        say(L("workCopy.conflict", { count: result.files.length }), true);
        return;
      }
      // Merged is merged, whatever fails from here on
      const merged = { ...result.copy, since: Date.now() };
      updateOwn(id, (s) => ({ ...s, workCopy: merged }));
      await moveThreadBackups(id, copy.root, copy.repo);
      // The copy may stay for what git ignores, and be discarded later: this work is in the project
      updateOwn(id, (s) => ({ ...s, messages: withFolder(s.messages, copy.root, copy.repo) }));
      const ignored = await git.ignoredInCopy(copy);
      let isKept = true;
      let aboutCommits = "";
      try {
        const branch = await git.keepCommits(merged);
        if (branch) aboutCommits = L("workCopy.commitsKept", { branch });
      } catch (err) {
        isKept = false;
        aboutCommits = L("workCopy.commitsNotKept", { error: reasonOf(err) });
      }
      if (ignored.length > 0 || !isKept) updateOwn(id, (s) => ({ ...s, workCopy: { ...merged, ignored, changed: isKept ? 0 : undefined } }));
      else await finish(id, copy);
      if (normalizeFsPath(store.workspaceDir()) === normalizeFsPath(copy.project)) {
        await hooks.refreshWorkspaceFiles?.(copy.project);
      }
      const done = L("workCopy.merged", { count: result.files.length });
      say(aboutCommits ? L("workCopy.mergedAnd", { done, commits: aboutCommits }) : done, !isKept);
    });

  const discard = (id: string, say: Say = showNotice): Promise<void> =>
    whileFree(id, false, say, async (copy) => {
      if (!(await hooks.ensureMessagesLoaded(id))) throw new Error(L("notices.threadReadFailed"));
      updateOwn(id, (s) => ({ ...s, messages: s.messages.map((m) => leaveCopy(m, copy, "discarded")) }));
      await finish(id, copy);
      await dropBackupsIn(id, copy.root);
      say(L("workCopy.discarded"));
    });

  return {
    rootOf,
    copyOf,
    make,
    settle,
    countAll,
    forgetCount,
    merge,
    discard,
    isBusy: (id: string): boolean => busy.has(id),
    isMergingInto: (folder: string): boolean =>
      [...busy.values()].some((repo) => repo !== "" && pathsOverlap(folder, repo)),
  };
}
