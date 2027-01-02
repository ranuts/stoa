import type { ShowNotice } from "../notice-duration";
import { batch } from "nsh";
import { workCopies } from "../harness/work-copy";
import { waitForWorkCopyIdle } from "./work-copy-actions";
import { leaveCopy } from "../work-copy-paths";
import { tr } from "../i18n";
import { isImageFilePath, loadImageFromPath } from "../images";
import { mountFileFromPath, type AttachedDocument } from "../harness/rag";
import { deletePersistedThread, markThreadsDeleted } from "../storage";
import { makeSession, nextId, type AppStore, threadsForDisk } from "../store/useAppStore";
import type { ImageAttachment, Session } from "../types";

/**
 * Forks the active session up to (and including) `msgId` into a new branched
 * thread with `forkOriginCount` so the inherited-history divider renders cleanly.
 */
export function forkSessionAtMessage(
  store: AppStore,
  msgId: string,
  showNotice: ShowNotice,
): void {
  const cur = store.activeSession();
  const idx = cur.messages.findIndex((m) => m.id === msgId);
  if (idx < 0) return;
  const copy = cur.workCopy;
  const sliced = cur.messages.slice(0, idx + 1).map((m) => {
    const message = { ...m, id: nextId("msg") };
    return copy ? leaveCopy(message, copy, "original") : message;
  });
  const isWorkLeft = sliced.some((m) => m.filesElsewhere === "original");
  const suffix = tr(store.locale(), "chatExtra.branchSuffix");
  const branchTitle =
    !cur.title || cur.title.endsWith(suffix) ? cur.title : `${cur.title}${suffix}`;
  const forked = {
    ...makeSession(branchTitle),
    messages: sliced,
    workspaceDir: cur.workspaceDir,
    forkOriginCount: sliced.length,
    updatedAt: Date.now(),
  };
  store.attachedDocs.set(store.attachedDocs(), forked.id);
  store.sessions.set([forked, ...store.sessions()]);
  store.activeSessionId.set(forked.id);
  store.mainView.set("chat");
  showNotice(tr(store.locale(), isWorkLeft ? "workCopy.forkedWithout" : "chatExtra.forkedNotice"));
}

/** A program knows its earlier conversation only in the folder it had it in. */
export const inFolder = (s: Session, workspaceDir: string | undefined): Session =>
  s.workspaceDir === workspaceDir ? s : { ...s, workspaceDir, cliSessionIds: undefined, cliSyncedIds: undefined };

/** Unbinds the workspace folder from the window and from the active thread. */
export function clearWorkspace(store: AppStore): void {
  const activeId = store.activeSessionId();
  store.workspaceDir.set("");
  store.workspaceFiles.set([]);
  store.sessions.update((list) =>
    list.map((s) => (s.id === activeId ? inFolder(s, undefined) : s)),
  );
}

export const DELETE_UNDO_MS = 8000;

interface PendingDelete {
  /** As they were when they were deleted. */
  threads: Session[];
  store: AppStore;
  ids: string[];
  restore: (ids: string[]) => void;
}

/** Threads taken off the list whose files are still there. They stay until nothing was deleted for a while. */
let awaitingDelete: PendingDelete[] = [];
let deleteTimer: ReturnType<typeof setTimeout> | undefined;

/** Brings a thread back that is being deleted, because something is about to write to it. */
export function keepDeletedSession(id: string): void {
  // The latest deletion knows the thread as it was last
  awaitingDelete.findLast((d) => d.ids.includes(id))?.restore([id]);
  awaitingDelete.forEach((d) => (d.ids = d.ids.filter((other) => other !== id)));
}

/** Deletes the files of threads that can no longer be brought back. Also run when the app quits. */
export async function finishPendingDeletes(): Promise<void> {
  const pending = awaitingDelete;
  awaitingDelete = [];
  clearTimeout(deleteTimer);
  await Promise.all(pending.map(deleteFiles));
}

async function deleteFiles({ store, ids, threads }: PendingDelete): Promise<void> {
  const alive = new Set(store.sessions().map((s) => s.id));
  const gone = ids.filter((id) => !alive.has(id));
  markThreadsDeleted([...alive], false);
  for (const value of [store.draft, store.pendingImages, store.attachedDocs]) value.forget(gone);
  const copies = threads.flatMap(({ id, workCopy }) => (workCopy && gone.includes(id) ? [{ id, workCopy }] : []));
  await Promise.all([
    ...gone.map((id) => deletePersistedThread(id)),
    // Wait for any in-flight merge/discard on this thread before removing its worktree
    ...copies.map(({ id, workCopy }) =>
      waitForWorkCopyIdle(id).then(() => workCopies.removeWorkCopy(workCopy, id).catch(() => undefined)),
    ),
  ]);
}

function restartDeleteTimer(): void {
  clearTimeout(deleteTimer);
  if (awaitingDelete.length > 0) deleteTimer = setTimeout(() => void finishPendingDeletes(), DELETE_UNDO_MS);
}

/**
 * Offers to undo what was just done, together with what the offer still on screen would undo, so
 * that a new one never takes the earlier away. `text` stands for both when `isSummary`.
 */
export function offerUndo(store: AppStore, text: string, undo: () => void, isSummary = false) {
  const earlier = store.undoOffer();
  const offer = {
    text: earlier && !isSummary ? `${text} ${earlier.text}` : text,
    undo: () => {
      undo();
      earlier?.undo();
      store.undoOffer.set(null);
    },
  };
  store.undoOffer.set(offer);
  restartDeleteTimer();
  setTimeout(() => {
    if (store.undoOffer() === offer) store.undoOffer.set(null);
  }, DELETE_UNDO_MS);
  return offer;
}

/**
 * Takes threads off the list, always leaving one to work in. Their files stay for
 * `DELETE_UNDO_MS`; the returned function brings the threads back until then.
 */
export function deleteSessionsWithUndo(store: AppStore, ids: string[]): () => void {
  const runningIds = store.runningIds().filter((id) => ids.includes(id));
  if (runningIds.length > 0) {
    // The answers end here, and what has arrived so far is still only in the overlays
    store.sessions.update((list) => threadsForDisk(list, { runningIds, overlays: store.overlays() }, [], ""));
  }
  const removeSet = new Set(ids);
  const before = store.sessions();
  const activeBefore = store.activeSessionId();
  const remaining = before.filter((s) => !removeSet.has(s.id));
  const fresh = remaining.length === 0 ? makeSession() : null;
  batch(() => {
    store.sessions.set(fresh ? [fresh] : remaining);
    if (removeSet.has(activeBefore)) store.activeSessionId.set((fresh ?? remaining[0]).id);
  });
  markThreadsDeleted(ids, true);
  const restore = (wanted: string[]) => {
    const now = store.sessions().filter((s) => s.id !== fresh?.id || s.messages.length > 0);
    const present = new Set(now.map((s) => s.id));
    const restored = [...now];
    // Each goes back below the thread it was listed under
    before.forEach((s, i) => {
      if (!removeSet.has(s.id) || !wanted.includes(s.id) || present.has(s.id)) return;
      const above = before.slice(0, i).reverse().find((p) => restored.some((r) => r.id === p.id));
      restored.splice(above ? restored.findIndex((r) => r.id === above.id) + 1 : 0, 0, s);
    });
    store.sessions.set(restored);
    markThreadsDeleted(wanted, false);
  };
  const entry: PendingDelete = { store, ids, restore, threads: before.filter((s) => removeSet.has(s.id)) };
  awaitingDelete = [...awaitingDelete, entry];
  restartDeleteTimer();
  return () => {
    if (!awaitingDelete.includes(entry)) return;
    awaitingDelete = awaitingDelete.filter((d) => d !== entry);
    batch(() => {
      restore(entry.ids);
      if (entry.ids.includes(activeBefore)) store.activeSessionId.set(activeBefore);
    });
  };
}

export async function handleDroppedFileUris(opts: {
  uris: string[];
  store: AppStore;
  onImportGguf: (path: string) => Promise<void>;
  showNotice: ShowNotice;
}): Promise<void> {
  const { uris, store, onImportGguf, showNotice } = opts;
  const threadId = store.activeSessionId();
  const mounted: AttachedDocument[] = [];
  const droppedImages: ImageAttachment[] = [];
  const unread: string[] = [];
  const nameOf = (path: string) => path.split(/[/\\]/).pop() ?? path;
  for (const uri of uris) {
    const clean = uri.startsWith("file://")
      ? decodeURIComponent(uri.replace(/^file:\/\//, ""))
      : uri;
    if (clean.toLowerCase().endsWith(".gguf")) {
      await onImportGguf(clean);
      continue;
    }
    if (isImageFilePath(clean)) {
      const img = await loadImageFromPath(clean);
      if (img) droppedImages.push(img);
      else unread.push(nameOf(clean));
      continue;
    }
    const doc = await mountFileFromPath(clean);
    if (doc) mounted.push(doc);
    else unread.push(nameOf(clean));
  }
  if (droppedImages.length > 0) {
    store.pendingImages.update((list) => [...list, ...droppedImages], threadId);
    showNotice(tr(store.locale(), "notices.droppedImages", { count: droppedImages.length }));
  }
  if (mounted.length > 0) {
    store.attachedDocs.update((list) => [...list, ...mounted], threadId);
    showNotice(tr(store.locale(), "notices.droppedFiles", { count: mounted.length }));
  }
  if (unread.length > 0) {
    showNotice(tr(store.locale(), "notices.unreadFiles", { names: unread.join(", ") }), true);
  }
}
