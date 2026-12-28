import type { WebMessage, WebThread } from "./web-providers";

export const STORAGE_THREADS_KEY = "stoa.web.threads.v1";
/** When each deleted conversation was deleted, so that a tab still showing it does not save it again. */
export const STORAGE_DELETED_KEY = "stoa.web.deletedThreads.v1";

const DELETED_KEPT_MS = 30 * 86_400_000;

type KeyValueStore = Pick<Storage, "getItem" | "setItem">;
type Deleted = Record<string, number>;

/** What the browser had no room for: images and files of some conversations, or every new change. */
export type Unsaved = "attachments" | "all" | null;

function readJson(store: KeyValueStore, key: string): unknown {
  try {
    return JSON.parse(store.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function isThread(value: unknown): value is WebThread {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Partial<Record<keyof WebThread, unknown>>;
  return (
    typeof t.id === "string" &&
    typeof t.title === "string" &&
    typeof t.updatedAt === "number" &&
    Array.isArray(t.messages)
  );
}

function readDeleted(store: KeyValueStore): Deleted {
  const saved = readJson(store, STORAGE_DELETED_KEY);
  if (typeof saved !== "object" || saved === null) return {};
  return Object.fromEntries(
    Object.entries(saved).filter((e): e is [string, number] => typeof e[1] === "number"),
  );
}

function messageSize(m: WebMessage): number {
  const files = m.attachments ?? [];
  return files.reduce(
    (sum, a) => sum + (a.dataUrl?.length ?? 0) + (a.textContent?.length ?? 0),
    m.content.length + (m.reasoning?.length ?? 0),
  );
}

/** Whether `a` says more than `b`, a copy of the same message: it is finished, longer, tells an error or is newer. */
function saysMore(a: WebMessage, b: WebMessage): boolean {
  const rank = (m: WebMessage) => [m.incomplete === "cut-off" ? 0 : 1, messageSize(m), m.error ? 1 : 0, m.writtenAt ?? 0];
  const [ra, rb] = [rank(a), rank(b)];
  const i = ra.findIndex((v, k) => v !== rb[k]);
  return i !== -1 && ra[i] > rb[i];
}

/** Returns `mine` itself when the stored copy adds nothing. */
function mergeThread(mine: WebThread, stored: WebThread, liveId?: string): WebThread {
  const theirs = new Map(stored.messages.map((m) => [m.id, m]));
  const known = new Set(mine.messages.map((m) => m.id));
  const replaced = new Set([...(mine.replaced ?? []), ...(stored.replaced ?? [])]);
  const messages = [
    ...mine.messages.map((m) => {
      const other = theirs.get(m.id);
      return other && m.id !== liveId && saysMore(other, m) ? other : m;
    }),
    ...stored.messages.filter((m) => !known.has(m.id)),
  ]
    .filter((m) => !replaced.has(m.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  const named = (stored.titledAt ?? 0) > (mine.titledAt ?? 0) ? stored : mine;
  if (
    named === mine &&
    stored.updatedAt <= mine.updatedAt &&
    replaced.size === (mine.replaced?.length ?? 0) &&
    messages.length === mine.messages.length &&
    messages.every((m, i) => m === mine.messages[i])
  ) {
    return mine;
  }
  return {
    ...mine,
    title: named.title,
    titledAt: named.titledAt,
    messages,
    replaced: replaced.size > 0 ? [...replaced] : undefined,
    updatedAt: Math.max(mine.updatedAt, stored.updatedAt),
  };
}

/** Newest first. */
function merge(
  mine: readonly WebThread[],
  stored: readonly WebThread[],
  deleted: Deleted,
  liveId?: string,
): WebThread[] {
  const byId = new Map(mine.map((t) => [t.id, t]));
  for (const t of stored) {
    const own = byId.get(t.id);
    byId.set(t.id, own ? mergeThread(own, t, liveId) : t);
  }
  return [...byId.values()].filter((t) => !(t.id in deleted)).sort((a, b) => b.updatedAt - a.updatedAt);
}

function readThreads(store: KeyValueStore): WebThread[] {
  const saved = readJson(store, STORAGE_THREADS_KEY);
  return Array.isArray(saved) ? saved.filter(isThread) : [];
}

/**
 * This tab's conversations together with what other tabs saved and deleted. The message `liveId`,
 * which is being written here, stays this tab's object.
 */
export function syncThreads(store: KeyValueStore, mine: readonly WebThread[], liveId?: string): WebThread[] {
  return merge(mine, readThreads(store), readDeleted(store), liveId);
}

function trySet(store: KeyValueStore, key: string, value: unknown): boolean {
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function withoutFiles(t: WebThread): WebThread {
  const strip = (m: WebMessage): WebMessage => ({
    ...m,
    attachments: m.attachments?.map(({ id, name, kind, size }) => ({ id, name, kind, size })),
  });
  return { ...t, messages: t.messages.map(strip) };
}

function hasFiles(t: WebThread): boolean {
  return t.messages.some((m) => m.attachments?.some((a) => a.dataUrl || a.textContent));
}

/** Saves all conversations, leaving out the files of the oldest ones when there is no room for them. */
function writeThreads(store: KeyValueStore, threads: readonly WebThread[]): Unsaved {
  const out = threads.filter((t) => t.messages.length > 0);
  if (trySet(store, STORAGE_THREADS_KEY, out)) return null;
  for (let i = out.length - 1; i >= 0; i--) {
    if (!hasFiles(out[i])) continue;
    out[i] = withoutFiles(out[i]);
    if (trySet(store, STORAGE_THREADS_KEY, out)) return "attachments";
  }
  return "all";
}

/**
 * Saves this tab's conversations without undoing what other tabs did. `remove` deletes some in
 * every tab; `restore` takes that back for conversations that are in `mine` again.
 */
export function saveThreads(
  store: KeyValueStore,
  mine: readonly WebThread[],
  change: { remove?: readonly string[]; restore?: readonly string[]; liveId?: string } = {},
): { threads: WebThread[]; unsaved: Unsaved } {
  const now = Date.now();
  const restored = new Set(change.restore);
  const deleted: Deleted = Object.fromEntries([
    ...Object.entries(readDeleted(store)).filter(([id, at]) => !restored.has(id) && now - at < DELETED_KEPT_MS),
    ...(change.remove ?? []).map((id): [string, number] => [id, now]),
  ]);
  const threads = merge(mine, readThreads(store), deleted, change.liveId);
  // The conversations go first: a deletion makes the room that the note about it needs.
  const unsaved = writeThreads(store, threads);
  const noted = !(change.remove || change.restore) || trySet(store, STORAGE_DELETED_KEY, deleted);
  return { threads, unsaved: noted ? unsaved : "all" };
}
