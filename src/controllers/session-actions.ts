import { tr } from "../i18n";
import { isImageFilePath, loadImageFromPath } from "../images";
import { mountFileFromPath, type AttachedDocument } from "../rag";
import { deletePersistedThread } from "../storage";
import { makeSession, nextId, type AppStore } from "../store/useAppStore";
import type { ImageAttachment } from "../types";

/**
 * Forks the active session up to (and including) `msgId` into a new branched
 * thread with `forkOriginCount` so the inherited-history divider renders cleanly.
 */
export function forkSessionAtMessage(
  store: AppStore,
  msgId: string,
  showNotice: (msg: string) => void,
): void {
  const cur = store.activeSession();
  const idx = cur.messages.findIndex((m) => m.id === msgId);
  if (idx < 0) return;
  const sliced = cur.messages.slice(0, idx + 1).map((m) => ({
    ...m,
    id: nextId("msg"),
  }));
  const branchTitle = cur.title.endsWith(" (branch)") ? cur.title : `${cur.title} (branch)`;
  const forked = {
    ...makeSession(branchTitle),
    messages: sliced,
    workspaceDir: cur.workspaceDir,
    forkOriginCount: sliced.length,
    updatedAt: Date.now(),
  };
  store.sessions.set([forked, ...store.sessions()]);
  store.activeSessionId.set(forked.id);
  store.mainView.set("chat");
  showNotice(tr(store.locale(), "chatExtra.forkedNotice"));
}

/**
 * Pure session & workspace drop helpers extracted from App.tsx to keep
 * the root component compact and maintainable.
 */
export function deleteSessionById(store: AppStore, id: string): void {
  void deletePersistedThread(id);
  const next = store.sessions().filter((s) => s.id !== id);
  if (next.length === 0) {
    const fresh = makeSession(store.t().newThread);
    store.sessions.set([fresh]);
    store.activeSessionId.set(fresh.id);
    return;
  }
  store.sessions.set(next);
  if (store.activeSessionId() === id) {
    store.activeSessionId.set(next[0].id);
  }
}

export function batchDeleteSessionsByIds(store: AppStore, ids: string[]): void {
  for (const id of ids) {
    void deletePersistedThread(id);
  }
  const removeSet = new Set(ids);
  const remaining = store.sessions().filter((s) => !removeSet.has(s.id));
  if (remaining.length === 0) {
    const fresh = makeSession(store.t().newThread);
    store.sessions.set([fresh]);
    store.activeSessionId.set(fresh.id);
    return;
  }
  store.sessions.set(remaining);
  if (removeSet.has(store.activeSessionId())) {
    store.activeSessionId.set(remaining[0].id);
  }
}

export async function handleDroppedFileUris(opts: {
  uris: string[];
  store: AppStore;
  onImportGguf: (path: string) => Promise<void>;
  showNotice: (msg: string) => void;
}): Promise<void> {
  const { uris, store, onImportGguf, showNotice } = opts;
  const mounted: AttachedDocument[] = [];
  const droppedImages: ImageAttachment[] = [];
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
      continue;
    }
    const doc = await mountFileFromPath(clean);
    if (doc) mounted.push(doc);
  }
  if (droppedImages.length > 0) {
    store.pendingImages.update((list) => [...list, ...droppedImages]);
    showNotice(tr(store.locale(), "notices.droppedImages", { count: droppedImages.length }));
  }
  if (mounted.length > 0) {
    store.attachedDocs.update((list) => [...list, ...mounted]);
    showNotice(tr(store.locale(), "notices.droppedFiles", { count: mounted.length }));
  }
}
