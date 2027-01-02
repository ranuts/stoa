import * as fs from "fs/promises";
import { signal } from "nsh";
import path from "path";
import process from "process";
import { sha256Hex } from "../gateway-credentials";
import { bytesToBase64 } from "../images";
import { normalizeFsPath } from "../platform";
import {
  isHiddenRunsLater,
  isRealPathInsideWorkspace,
  isSensitivePath,
  resolveSymlinkTarget,
  resolveToolPath,
} from "./tools/sandbox";

/** The old text of a larger file is not kept, so writing to it cannot be undone. */
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
const BACKUP_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** What a file was before a write. */
export interface WriteBackup {
  fullPath: string;
  existed: boolean;
  tooLarge?: boolean;
  previousContent?: string;
  /** Base64 of a file that is not UTF-8 text, so that undo gives back the same bytes. */
  previousBytes?: string;
  /** The call replaced the whole file, so only the backup can tell a diff what was there before. */
  isRewrite: boolean;
}

interface SavedBackup extends WriteBackup {
  /** SHA-256 of what the tool wrote, to tell whether the file was edited since. */
  writtenHash: string;
  undone?: boolean;
}

interface BackupIndex {
  dir: string;
  /** Backup files by tool call. */
  files: Map<string, string>;
  /** Those asked for so far, or their reading; the old text stays in memory only where a diff needs it. */
  entries: Map<string, SavedBackup | Promise<void>>;
  /** Until it ends, a backup that is not among the files may still turn up. */
  listing: Promise<void> | null;
}

let backupIndex: BackupIndex | null = null;
const backupVersion = signal(0);
const backupsChanged = () => backupVersion.update((v) => v + 1);
/** Another number whenever backups become known or change. */
export const backupsRevision = (): number => backupVersion();
let loadedTimer: ReturnType<typeof setTimeout> | null = null;
/** A reply can have written many files; what depends on their backups looks again once, not for each. */
const backupLoaded = () => {
  loadedTimer ??= setTimeout(() => {
    loadedTimer = null;
    backupsChanged();
  }, 30);
};

const withoutUnusedText = (b: SavedBackup): SavedBackup =>
  ({ ...b, previousBytes: undefined, ...(b.isRewrite ? {} : { previousContent: undefined }) });

const encodeCallId = (toolCallId: string): string =>
  encodeURIComponent(toolCallId).replaceAll(".", "%2E");

function parseBackupCallId(name: string): string | null {
  if (!name.endsWith(".json")) return null;
  const firstDot = name.indexOf(".");
  if (firstDot <= 0) return null;
  const raw = name.slice(firstDot + 1, -".json".length);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Backups are files, so that undo outlives a restart. The first use lists them and removes old ones. */
function openBackups(): BackupIndex | null {
  if (!process.dataDir) return null;
  const dir = `${process.dataDir}/undo`;
  if (backupIndex?.dir === dir) return backupIndex;
  const index: BackupIndex = { dir, files: new Map(), entries: new Map(), listing: null };
  backupIndex = index;
  index.listing = (async () => {
    const cutoff = Date.now() - BACKUP_MAX_AGE_MS;
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      const callId = parseBackupCallId(name);
      if (!callId) continue;
      const file = `${dir}/${name}`;
      const stat = await fs.stat(file).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.unlink(file).catch(() => undefined);
      else index.files.set(callId, file);
    }
    index.listing = null;
    backupsChanged();
  })();
  return index;
}

const threadPrefix = (sessionId: string) => `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}.`;

const MAX_CACHED_TEXT_CHARS = 16 * 1024 * 1024;
const cachedAt = new Map<string, number>();

/**
 * Keeps cached diff texts bounded. Entries older than 2s that exist on disk are evicted so
 * switching back to an earlier thread reloads them on demand; freshly loaded entries drop only
 * their text to avoid reload thrashing if >16 MB of diffs are visible simultaneously.
 */
function putCachedBackup(index: BackupIndex, toolCallId: string, value: SavedBackup | Promise<void>): void {
  index.entries.delete(toolCallId);
  index.entries.set(toolCallId, value);
  cachedAt.set(toolCallId, Date.now());
  if (value instanceof Promise || !value.previousContent) return;
  const sizeOf = (e: SavedBackup | Promise<void>) => (e instanceof Promise ? 0 : (e.previousContent?.length ?? 0));
  let total = [...index.entries.values()].reduce((sum, e) => sum + sizeOf(e), 0);
  const now = Date.now();
  for (const [id, entry] of index.entries) {
    if (total <= MAX_CACHED_TEXT_CHARS) return;
    if (entry instanceof Promise || id === toolCallId) continue;
    total -= sizeOf(entry);
    const ageMs = now - (cachedAt.get(id) ?? 0);
    if (index.files.has(id) && ageMs > 2000) {
      index.entries.delete(id);
      cachedAt.delete(id);
    } else {
      index.entries.set(id, { ...entry, previousContent: undefined });
    }
  }
}

/** A backup of an earlier run is read when first asked for, and counts as missing until then. */
function savedBackup(toolCallId: string): SavedBackup | null {
  backupVersion();
  const index = openBackups();
  const entry = index?.entries.get(toolCallId);
  if (entry) return entry instanceof Promise ? null : entry;
  const file = index?.files.get(toolCallId);
  if (!index || !file) return null;
  // Saved, undone, moved or deleted in the meantime, it is no longer what was read
  const isCurrent = () => index.entries.get(toolCallId) === reading;
  const reading: Promise<void> = fs
    .readFile(file, "utf8")
    .then((raw) => {
      const backup = withoutUnusedText(JSON.parse(raw) as SavedBackup);
      if (isCurrent()) putCachedBackup(index, toolCallId, backup);
    })
    .catch(() => {
      if (!isCurrent()) return;
      // An unreadable backup is no backup
      index.entries.delete(toolCallId);
      if (index.files.get(toolCallId) === file) index.files.delete(toolCallId);
    })
    .then(backupLoaded);
  putCachedBackup(index, toolCallId, reading);
  return null;
}

/** Waits until all that is known of these calls' backups is read. An unreadable one counts as missing. */
export async function loadBackups(toolCallIds: string[]): Promise<void> {
  const index = openBackups();
  if (!index) return;
  await index.listing;
  await Promise.all(
    toolCallIds.map((id) => {
      savedBackup(id);
      return index.entries.get(id);
    }),
  );
}

/** Reads what a write is about to change; null when it could not be put back faithfully. */
export async function captureWriteBackup(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): Promise<WriteBackup | null> {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    const rawPath = String(parsed.path ?? "").trim();
    if (!rawPath) return null;
    const rawResolved = resolveToolPath(rawPath, workspaceDir);
    const fullPath = await resolveSymlinkTarget(rawResolved);
    if (isSensitivePath(fullPath) || isHiddenRunsLater(rawResolved, fullPath)) return null;
    if (workspaceDir && !(await isRealPathInsideWorkspace(fullPath, workspaceDir))) return null;
    const existed = await fs.exists(fullPath);
    const base = { fullPath, existed, isRewrite: toolName !== "edit_file" };
    if (!existed) return base;
    const st = await fs.stat(fullPath);
    if (!st.isFile()) return null;
    if (st.size > MAX_BACKUP_BYTES) return { ...base, tooLarge: true };
    const previousContent = await fs.readFile(fullPath, "utf8").catch(() => null);
    // Text that does not survive a UTF-8 round trip cannot be restored faithfully.
    if (previousContent !== null && !previousContent.includes("\uFFFD")) return { ...base, previousContent };
    return { ...base, previousBytes: bytesToBase64(await fs.readFile(fullPath)) };
  } catch {
    // Guessing "new file" here would let undo delete it.
    return null;
  }
}

/** Keeps the backup of a write that succeeded. When that fails, no undo is offered. */
export async function saveWriteBackup(
  sessionId: string,
  toolCallId: string,
  backup: WriteBackup,
): Promise<void> {
  const index = openBackups();
  if (!index) return;
  try {
    const writtenHash = await sha256Hex(await fs.readFile(backup.fullPath, "utf8"));
    const saved: SavedBackup = { ...backup, writtenHash };
    const file = `${index.dir}/${threadPrefix(sessionId)}${encodeCallId(toolCallId)}.json`;
    await fs.mkdir(index.dir, { recursive: true });
    await fs.writeFile(file, JSON.stringify(saved));
    index.files.set(toolCallId, file);
    putCachedBackup(index, toolCallId, withoutUnusedText(saved));
    backupsChanged();
  } catch {
    // The write itself worked, so the tool must not fail
  }
}

/**
 * Deletes the backups of a removed thread. A branch shares the tool calls it was copied with, so
 * `ownersOf` names, for some calls, the thread that still shows them, and their backups go over to it.
 */
export async function deleteThreadBackups(
  sessionId: string,
  ownersOf: (toolCallIds: string[]) => Promise<Map<string, string>>,
): Promise<void> {
  const index = openBackups();
  if (!index) return;
  await index.listing;
  const names = (await fs.readdir(index.dir).catch(() => [] as string[])).filter(
    (name) => name.startsWith(threadPrefix(sessionId)) && parseBackupCallId(name) !== null,
  );
  if (names.length === 0) return;
  const callOf = (name: string) => parseBackupCallId(name) ?? "";
  const owners = await ownersOf(names.map(callOf));
  for (const name of names) {
    const toolCallId = callOf(name);
    const owner = owners.get(toolCallId);
    if (owner) {
      const file = `${index.dir}/${threadPrefix(owner)}${encodeCallId(toolCallId)}.json`;
      const isMoved = await fs.rename(`${index.dir}/${name}`, file).then(() => true, () => false);
      if (isMoved) index.files.set(toolCallId, file);
      continue;
    }
    await fs.unlink(`${index.dir}/${name}`).catch(() => undefined);
    index.files.delete(toolCallId);
    index.entries.delete(toolCallId);
  }
  backupsChanged();
}

/** The files of a copy are now those of the project, so that is where undo has to look for them. */
export async function moveThreadBackups(sessionId: string, from: string, to: string): Promise<void> {
  const index = openBackups();
  if (!index) return;
  await index.listing;
  const normFrom = normalizeFsPath(from);
  const normTo = normalizeFsPath(to);
  const win = /^[A-Z]:(?:\/|$)/.test(normFrom);
  const cmpFrom = `${win ? normFrom.toLowerCase() : normFrom}/`;
  const names = await fs.readdir(index.dir).catch(() => [] as string[]);
  for (const name of names.filter((n) => n.startsWith(threadPrefix(sessionId)))) {
    const callId = parseBackupCallId(name);
    if (!callId) continue;
    const file = `${index.dir}/${name}`;
    const backup = await fs.readFile(file, "utf8").then((raw) => JSON.parse(raw) as SavedBackup).catch(() => null);
    if (!backup?.fullPath) continue;
    const normFull = normalizeFsPath(backup.fullPath);
    const cmpFull = win ? normFull.toLowerCase() : normFull;
    if (!cmpFull.startsWith(cmpFrom)) continue;
    try {
      await fs.writeFile(file, JSON.stringify({ ...backup, fullPath: `${normTo}${normFull.slice(normFrom.length)}` }));
      index.entries.delete(callId);
    } catch {
      // keep remaining backups migrating even if one file fails
    }
  }
  backupsChanged();
}

/** Forgets the backups of files in a folder that is gone. */
export async function dropBackupsIn(sessionId: string, folder: string): Promise<void> {
  const index = openBackups();
  if (!index) return;
  await index.listing;
  const normFolder = normalizeFsPath(folder);
  const win = /^[A-Z]:(?:\/|$)/.test(normFolder);
  const cmpFolder = `${win ? normFolder.toLowerCase() : normFolder}/`;
  const names = await fs.readdir(index.dir).catch(() => [] as string[]);
  for (const name of names.filter((n) => n.startsWith(threadPrefix(sessionId)))) {
    const callId = parseBackupCallId(name);
    if (!callId) continue;
    const file = `${index.dir}/${name}`;
    const backup = await fs.readFile(file, "utf8").then((raw) => JSON.parse(raw) as SavedBackup).catch(() => null);
    if (!backup?.fullPath) continue;
    const normFull = normalizeFsPath(backup.fullPath);
    const cmpFull = win ? normFull.toLowerCase() : normFull;
    if (!cmpFull.startsWith(cmpFolder)) continue;
    await fs.unlink(file).catch(() => undefined);
    index.files.delete(callId);
    index.entries.delete(callId);
  }
  backupsChanged();
}

export const isWriteUndone = (toolCallId: string): boolean => Boolean(savedBackup(toolCallId)?.undone);

export function hasUndoableBackup(toolCallId: string): boolean {
  const entry = savedBackup(toolCallId);
  return Boolean(entry && !entry.undone && !entry.tooLarge);
}

export function isTooLargeToUndo(toolCallId: string): boolean {
  return Boolean(savedBackup(toolCallId)?.tooLarge);
}

/** The file was rewritten and what it held before was not kept, so a diff can only show the new text. */
export function isEarlierTextMissing(toolCallId: string): boolean {
  const entry = savedBackup(toolCallId);
  return Boolean(entry && entry.isRewrite && entry.existed && entry.previousContent === undefined);
}

/** A backup says what the file held, or that it is new. */
export function isEarlierTextKnown(toolCallId: string): boolean {
  const entry = savedBackup(toolCallId);
  return Boolean(entry && (!entry.existed || entry.previousContent !== undefined));
}

/** Looked for or read right now: what is made of it has to be made again. */
export function isBackupLoading(toolCallId: string): boolean {
  if (savedBackup(toolCallId)) return false;
  const index = openBackups();
  return Boolean(index && (index.listing || index.entries.has(toolCallId)));
}

/** What the file held before it was rewritten; null when it is new or that text was not kept. */
export function contentBeforeWrite(toolCallId: string): string | null {
  return savedBackup(toolCallId)?.previousContent ?? null;
}

export interface UndoFileWriteResult {
  ok: boolean;
  code: "no_backup" | "undone" | "changed" | "restored" | "removed" | "failed";
  fileName?: string;
  error?: string;
  message: string;
}

let undoListener: ((toolCallId: string) => void) | null = null;
/** Backups go after some days, but what was undone stays undone, so the conversations keep it. */
export function onWriteUndone(listener: ((toolCallId: string) => void) | null): void {
  undoListener = listener;
}

const undoingCalls = new Set<string>();

/** Restores the pre-write file state (or removes a newly created file). */
export async function undoFileWrite(toolCallId: string): Promise<UndoFileWriteResult> {
  if (undoingCalls.has(toolCallId)) {
    return { ok: false, code: "failed", message: "Undo is already in progress" };
  }
  undoingCalls.add(toolCallId);
  try {
    await loadBackups([toolCallId]);
    const index = openBackups();
    const file = index?.files.get(toolCallId);
    const noBackup: UndoFileWriteResult = { ok: false, code: "no_backup", message: "No backup available to undo" };
    const known = index?.entries.get(toolCallId);
    const isUndone = known && !(known instanceof Promise) && known.undone;
    if (!index || !file) return noBackup;
    const raw = await fs.readFile(file, "utf8").catch(() => null);
    if (raw === null) return noBackup;
    const backup = JSON.parse(raw) as SavedBackup;
    if (backup.tooLarge) return noBackup;
    if (backup.undone || isUndone) return { ok: false, code: "undone", message: "This edit was already undone" };
    const lst = await fs.lstat(backup.fullPath).catch(() => null);
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) {
      return {
        ok: false,
        code: "changed",
        message: "File changed after this edit, so it was not undone",
      };
    }
    const realTarget = await resolveSymlinkTarget(backup.fullPath);
    if (normalizeFsPath(realTarget) !== normalizeFsPath(backup.fullPath) || isSensitivePath(realTarget)) {
      return {
        ok: false,
        code: "changed",
        message: "File changed after this edit, so it was not undone",
      };
    }
    const current = await fs.readFile(backup.fullPath, "utf8").catch(() => null);
    if (current === null || (await sha256Hex(current)) !== backup.writtenHash) {
      return {
        ok: false,
        code: "changed",
        message: "File changed after this edit, so it was not undone",
      };
    }
    if (backup.existed) {
      const payload =
        backup.previousBytes !== undefined
          ? Uint8Array.from(atob(backup.previousBytes), (c) => c.charCodeAt(0))
          : (backup.previousContent ?? "");
      const tmpPath = `${backup.fullPath}.stoa-undo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
      try {
        await fs.writeFile(tmpPath, payload);
        await fs.rename(tmpPath, backup.fullPath);
      } catch (writeErr) {
        await fs.unlink(tmpPath).catch(() => undefined);
        throw writeErr;
      }
    } else {
      await fs.unlink(backup.fullPath);
    }
    const undone: SavedBackup = { ...backup, undone: true };
    putCachedBackup(index, toolCallId, withoutUnusedText(undone));
    backupsChanged();
    undoListener?.(toolCallId);
    // The diff still needs the old text. If this fails, the hash refuses a second undo after a restart
    await fs.writeFile(file, JSON.stringify(undone)).catch(() => undefined);
    const name = path.basename(backup.fullPath);
    return {
      ok: true,
      code: backup.existed ? "restored" : "removed",
      fileName: name,
      message: backup.existed ? `Restored ${name}` : `Removed newly created ${name}`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "failed",
      error: errMsg,
      message: `Undo failed: ${errMsg}`,
    };
  } finally {
    undoingCalls.delete(toolCallId);
  }
}
