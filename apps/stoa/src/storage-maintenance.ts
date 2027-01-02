import * as fs from "fs/promises";
import process from "process";
import {
  attachmentOfFile,
  isThreadPart,
  isThreadPartOrLeftover,
  namedThreadParts,
  referencedAttachments,
  withoutStoredParts,
  WRITE_LIMIT,
  writablePiece,
} from "./attachment-files";
import { sha256Hex } from "./gateway-credentials";
import { CLOUD_PROVIDERS } from "./inference/cloud-presets";
import type { DiscoveredGguf } from "./inference/engine";
import { SESSION_SLOT_PREFIX } from "./inference/kv-cache";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";
import { isDesktopPlatform } from "./platform";
import { betweenSaves, isSavedByNewerVersion, withLoadedMessages } from "./storage";
import type { Session } from "./types";

export interface LocalModelFileEntry {
  name: string;
  path: string;
  size: number;
  kind: "gguf" | "whisper";
}

export interface ExternalCacheGroup {
  source: string;
  bytes: number;
  count: number;
}

export interface StoredCredentialEntry {
  id: string;
  label: string;
}

export interface StorageUsageReport {
  dataDir: string;
  kvSlotsBytes: number;
  kvSlotsCount: number;
  tempCacheBytes: number;
  tempCacheCount: number;
  partialDownloadsBytes: number;
  partialDownloadsCount: number;
  runtimeBytes: number;
  runtimeCount: number;
  modelsBytes: number;
  modelsCount: number;
  modelFiles: LocalModelFileEntry[];
  threadsBytes: number;
  threadsCount: number;
  reclaimableBytes: number;
  totalBytes: number;
}

export interface CleanupOutcome {
  freedBytes: number;
  removedFiles: number;
}

export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function resolveDataDir(customDataDir?: string): string {
  if (customDataDir !== undefined) return customDataDir;
  return process.dataDir ?? "";
}

function safeTmpDir(): string {
  const raw = (process.env.TMPDIR || process.env.TEMP || process.env.TMP || "/tmp").replaceAll("\\", "/");
  return raw.replace(/\/+$/, "") || "/";
}

async function scanFlatDir(
  dir: string,
  predicate?: (name: string) => boolean,
): Promise<{
  bytes: number;
  count: number;
  files: Array<{ name: string; path: string; size: number; mtimeMs: number }>;
}> {
  const files: Array<{ name: string; path: string; size: number; mtimeMs: number }> = [];
  let bytes = 0;
  try {
    const entries = await fs.readdir(dir);
    for (const name of entries) {
      if (predicate && !predicate(name)) continue;
      const full = `${dir}/${name}`;
      const st = await fs.stat(full).catch(() => null);
      if (!st || !st.isFile()) continue;
      bytes += st.size;
      files.push({ name, path: full, size: st.size, mtimeMs: st.mtimeMs });
    }
  } catch {
    // directory does not exist yet
  }
  return { bytes, count: files.length, files };
}

async function scanDirRecursive(
  dir: string,
  maxDepth = 4,
): Promise<{ bytes: number; count: number; files: Array<{ path: string; size: number; mtimeMs: number }> }> {
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  let bytes = 0;
  const walk = async (cur: string, depth: number): Promise<void> => {
    if (depth < 0) return;
    let entries: string[];
    try {
      entries = await fs.readdir(cur);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = `${cur}/${name}`;
      const st = await fs.lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(full, depth - 1);
      } else if (st.isFile()) {
        bytes += st.size;
        files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  await walk(dir, maxDepth);
  return { bytes, count: files.length, files };
}

async function scanTempArtifactHtmls(tmpDir = safeTmpDir()): Promise<{
  bytes: number;
  count: number;
  files: Array<{ name: string; path: string; size: number; mtimeMs: number }>;
}> {
  return scanFlatDir(
    tmpDir,
    (name) => name.startsWith("stoa-artifact-") && name.endsWith(".html"),
  );
}

/**
 * Inspects local Stoa disk usage across KV cache snapshots, temp caches
 * (`voice/`, `spills/`, `/tmp/stoa-artifact-*.html`), incomplete `.part`
 * downloads, on-demand runtime binaries (`runtime/`), downloaded `.gguf` and
 * Whisper `.bin` models, and persisted conversation threads.
 */
export async function inspectStorageUsage(
  customDataDir?: string,
  customTmpDir?: string,
): Promise<StorageUsageReport> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) {
    return {
      dataDir: "",
      kvSlotsBytes: 0,
      kvSlotsCount: 0,
      tempCacheBytes: 0,
      tempCacheCount: 0,
      partialDownloadsBytes: 0,
      partialDownloadsCount: 0,
      runtimeBytes: 0,
      runtimeCount: 0,
      modelsBytes: 0,
      modelsCount: 0,
      modelFiles: [],
      threadsBytes: 0,
      threadsCount: 0,
      reclaimableBytes: 0,
      totalBytes: 0,
    };
  }

  const [
    kvSlots,
    voice,
    spills,
    traces,
    artifactsPreview,
    cliTmp,
    undo,
    composer,
    tmpArtifacts,
    allModelsDir,
    runtimeDir,
    threads,
    attachments,
    indexStat,
    indexBackupStat,
  ] = await Promise.all([
    scanFlatDir(`${dataDir}/kv-slots`),
    scanFlatDir(`${dataDir}/voice`),
    scanFlatDir(`${dataDir}/spills`),
    scanFlatDir(`${dataDir}/traces`),
    scanDirRecursive(`${dataDir}/artifacts-preview`, 3),
    scanDirRecursive(`${dataDir}/tmp`, 3),
    scanFlatDir(`${dataDir}/undo`),
    scanFlatDir(`${dataDir}/composer`),
    customTmpDir !== undefined || isDesktopPlatform()
      ? scanTempArtifactHtmls(customTmpDir)
      : Promise.resolve({ bytes: 0, count: 0, files: [] }),
    scanFlatDir(`${dataDir}/models`),
    scanDirRecursive(`${dataDir}/runtime`, 4),
    scanFlatDir(`${dataDir}/threads`, (name) => name.endsWith(".jsonl") || isThreadPart(name)),
    scanFlatDir(`${dataDir}/attachments`),
    fs.stat(`${dataDir}/index.json`).catch(() => null),
    fs.stat(`${dataDir}/index.json.bak`).catch(() => null),
  ]);

  const partFiles = allModelsDir.files.filter((f) => f.name.endsWith(".part"));
  const partModels = {
    bytes: partFiles.reduce((acc, f) => acc + f.size, 0),
    count: partFiles.length,
    files: partFiles,
  };
  const ggufFiles = allModelsDir.files.filter((f) => f.name.endsWith(".gguf"));
  const ggufModels = {
    bytes: ggufFiles.reduce((acc, f) => acc + f.size, 0),
    count: ggufFiles.length,
    files: ggufFiles,
  };
  const whisperFiles = allModelsDir.files.filter(
    (f) => f.name.startsWith("ggml-") && f.name.endsWith(".bin"),
  );
  const whisperModels = {
    bytes: whisperFiles.reduce((acc, f) => acc + f.size, 0),
    count: whisperFiles.length,
    files: whisperFiles,
  };

  const modelFiles: LocalModelFileEntry[] = [
    ...ggufModels.files.map((f) => ({
      name: f.name,
      path: f.path,
      size: f.size,
      kind: "gguf" as const,
    })),
    ...whisperModels.files.map((f) => ({
      name: f.name,
      path: f.path,
      size: f.size,
      kind: "whisper" as const,
    })),
  ].sort((a, b) => b.size - a.size);

  const modelsBytes = ggufModels.bytes + whisperModels.bytes;
  const modelsCount = modelFiles.length;
  const tempCacheBytes = voice.bytes + spills.bytes + traces.bytes + artifactsPreview.bytes + cliTmp.bytes + tmpArtifacts.bytes;
  const tempCacheCount = voice.count + spills.count + traces.count + artifactsPreview.count + cliTmp.count + tmpArtifacts.count;
  const threadsBytes = threads.bytes + attachments.bytes + composer.bytes + undo.bytes + (indexStat?.size ?? 0) + (indexBackupStat?.size ?? 0);
  const reclaimableBytes = kvSlots.bytes + tempCacheBytes + partModels.bytes;
  const totalBytes = reclaimableBytes + runtimeDir.bytes + modelsBytes + threadsBytes;

  return {
    dataDir,
    kvSlotsBytes: kvSlots.bytes,
    kvSlotsCount: kvSlots.count,
    tempCacheBytes,
    tempCacheCount,
    partialDownloadsBytes: partModels.bytes,
    partialDownloadsCount: partModels.count,
    runtimeBytes: runtimeDir.bytes,
    runtimeCount: runtimeDir.count,
    modelsBytes,
    modelsCount,
    modelFiles,
    threadsBytes,
    threadsCount: threads.files.filter((f) => f.name.endsWith(".jsonl")).length,
    reclaimableBytes,
    totalBytes,
  };
}

async function removeTree(dir: string, maxDepth = 4): Promise<void> {
  if (maxDepth < 0) return;
  const entries = await fs.readdir(dir).catch(() => null);
  if (!entries) return;
  for (const name of entries) {
    const full = `${dir}/${name}`;
    const st = await fs.lstat(full).catch(() => null);
    if (!st) continue;
    if (st.isSymbolicLink()) await fs.unlink(full).catch(() => undefined);
    else if (st.isDirectory()) await removeTree(full, maxDepth - 1);
    else await fs.unlink(full).catch(() => undefined);
  }
  await fs.rmdir(dir).catch(() => undefined);
}

async function unlinkScannedFiles(
  files: Array<{ path: string; size: number }>,
): Promise<CleanupOutcome> {
  let freedBytes = 0;
  let removedFiles = 0;
  for (const f of files) {
    try {
      await fs.unlink(f.path);
      freedBytes += f.size;
      removedFiles += 1;
    } catch {
      // ignore locked or already removed file
    }
  }
  return { freedBytes, removedFiles };
}

/**
 * Safely clears regenerable runtime caches (`kv-slots/`, `voice/`, `spills/`,
 * and `/tmp/stoa-artifact-*.html`) without touching user threads, settings,
 * memories, or downloaded GGUF models. Undo backups are the only copy of a file an AI edit
 * replaced, so they stay; they expire by themselves.
 */
export async function clearRuntimeCaches(
  customDataDir?: string,
  customTmpDir?: string,
): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };

  const [kvSlots, voice, spills, traces, artifactsPreview, cliTmp, tmpArtifacts] = await Promise.all([
    scanFlatDir(`${dataDir}/kv-slots`),
    scanFlatDir(`${dataDir}/voice`),
    scanFlatDir(`${dataDir}/spills`),
    scanFlatDir(`${dataDir}/traces`),
    scanDirRecursive(`${dataDir}/artifacts-preview`, 3),
    scanDirRecursive(`${dataDir}/tmp`, 3),
    customTmpDir !== undefined || isDesktopPlatform()
      ? scanTempArtifactHtmls(customTmpDir)
      : Promise.resolve({ bytes: 0, count: 0, files: [] }),
  ]);

  const outcome = await unlinkScannedFiles([
    ...kvSlots.files,
    ...voice.files,
    ...spills.files,
    ...traces.files,
    ...artifactsPreview.files,
    ...cliTmp.files,
    ...tmpArtifacts.files,
  ]);
  await removeTree(`${dataDir}/artifacts-preview`, 3);
  await removeTree(`${dataDir}/tmp`, 3);
  return outcome;
}

/**
 * Removes cancelled/incomplete `.part` GGUF download fragments from `${dataDir}/models/`.
 */
export async function clearPartialDownloads(customDataDir?: string): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };
  const partModels = await scanFlatDir(`${dataDir}/models`, (name) => name.endsWith(".part"));
  return unlinkScannedFiles(partModels.files);
}

/**
 * Deletes a single Stoa-managed model file strictly inside `${dataDir}/models/`.
 * Never touches external Ollama / HuggingFace / LM Studio directories.
 */
export async function deleteLocalModelFile(
  filePath: string,
  customDataDir?: string,
): Promise<{ ok: boolean; freedBytes: number; error?: string }> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { ok: false, freedBytes: 0, error: "Data directory unavailable" };
  const modelsRoot = `${dataDir.replaceAll("\\", "/").replace(/\/+$/, "")}/models/`;
  const normalized = filePath.replaceAll("\\", "/");
  const isWinDrive = /^[a-zA-Z]:\//.test(modelsRoot) || /^[a-zA-Z]:\//.test(normalized);
  const matchesRoot = isWinDrive
    ? normalized.toLowerCase().startsWith(modelsRoot.toLowerCase())
    : normalized.startsWith(modelsRoot);
  if (!matchesRoot) {
    return { ok: false, freedBytes: 0, error: "Refused to delete file outside Stoa models directory" };
  }
  const rel = normalized.slice(modelsRoot.length);
  if (!rel || rel.includes("/") || rel.includes("..")) {
    return { ok: false, freedBytes: 0, error: "Invalid model filename" };
  }
  const st = await fs.stat(normalized).catch(() => null);
  if (!st || !st.isFile()) {
    return { ok: false, freedBytes: 0, error: "Model file not found" };
  }
  await fs.unlink(normalized);
  return { ok: true, freedBytes: st.size };
}

/**
 * Removes on-demand installed runtime binaries (`llama-server`, `ffmpeg`,
 * `whisper-cli`) under `${dataDir}/runtime/` so users can free space or cleanly
 * reinstall them from `Settings → Engine & Storage`.
 */
export async function clearRuntimeBinaries(customDataDir?: string): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };
  const runtimeDir = await scanDirRecursive(`${dataDir}/runtime`, 4);
  return unlinkScannedFiles(runtimeDir.files);
}

/**
 * Serializes all conversation threads into a portable JSON backup string.
 */
export function exportAllThreadsBackup(sessions: Session[]): string {
  return JSON.stringify(
    {
      app: "Stoa",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      threadCount: sessions.length,
      sessions,
    },
    null,
    2,
  );
}

/**
 * Parses and validates a JSON backup created by `exportAllThreadsBackup`.
 * Returns normalized sessions ready to merge into the store.
 */
export function parseThreadsBackupJson(raw: string): Session[] {
  const parsed = JSON.parse(raw) as { sessions?: unknown } | unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && "sessions" in parsed && Array.isArray((parsed as { sessions?: unknown }).sessions)
      ? (parsed as { sessions: unknown[] }).sessions
      : null;
  if (!list) {
    throw new Error("Invalid Stoa thread backup format");
  }
  return list.map(sessionFromBackup).filter((s): s is Session => s !== null);
}

/** Null for what is not a thread. Allowlists only portable fields from untrusted backup files. */
function sessionFromBackup(item: unknown): Session | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as Partial<Session>;
  if (typeof rec.id !== "string" || !rec.id.trim() || !Array.isArray(rec.messages)) return null;
  const isSafeInlineImage = (url: unknown): boolean =>
    typeof url === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(url.slice(0, 64));
  const validMsgs = rec.messages
    .filter(
      (m): m is Session["messages"][number] =>
        Boolean(
          m &&
            typeof m === "object" &&
            typeof m.id === "string" &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string",
        ),
    )
    .map((m) => {
      const cleaned = withoutStoredParts(m);
      if (!cleaned.images) return cleaned;
      const safeImages = cleaned.images.filter((img) => isSafeInlineImage(img?.dataUrl));
      return safeImages.length === cleaned.images.length
        ? cleaned
        : { ...cleaned, images: safeImages.length > 0 ? safeImages : undefined };
    });
  return {
    id: rec.id.trim(),
    title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "Imported Thread",
    messages: validMsgs,
    messagesLoaded: true,
    updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
    ...(typeof rec.pinned === "boolean" ? { pinned: rec.pinned } : {}),
    ...(typeof rec.compactedThroughId === "string" ? { compactedThroughId: rec.compactedThroughId } : {}),
    ...(typeof rec.forkOriginCount === "number" ? { forkOriginCount: rec.forkOriginCount } : {}),
  };
}

/** The thread with its messages, or null when they cannot be read. */
async function readableThread(session: Session, dataDir?: string): Promise<Session | null> {
  try {
    const [{ loadError: _error, ...loaded }] = await withLoadedMessages([session], dataDir);
    return loaded;
  } catch {
    return null;
  }
}

/** Splits `sessions` into those that can be read, with their messages, and the titles of the others. */
export async function collectReadableThreads(
  sessions: Session[],
): Promise<{ threads: Session[]; unreadable: string[] }> {
  const threads: Session[] = [];
  const unreadable: string[] = [];
  for (const session of sessions) {
    const loaded = await readableThread(session);
    if (loaded) threads.push(loaded);
    else unreadable.push(session.title);
  }
  return { threads, unreadable };
}

const BACKUP_LIST = "backup.json";
/** Ending of the folder of a backup that is still being written. */
const UNFINISHED = ".incomplete";
const BACKUP_FILE_RE = /^(\d+\.part|backup\.json)$/;

/** Describes a backup that is too large for one file. Its parts put together are a backup in one file. */
interface BackupList {
  app: "Stoa";
  formatVersion: 2;
  exportedAt: string;
  threadCount: number;
  unreadable: string[];
  parts: Array<{ file: string; chars: number }>;
}

export interface ThreadsBackup {
  /** A `.json` file, or a folder when the threads do not fit into one file. */
  path: string;
  count: number;
  /** Titles of the threads that are not in it. */
  unreadable: string[];
}

function backupStamp(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `${day}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

/** What an earlier backup left that never got finished. */
async function removeUnfinishedBackups(backupDir: string): Promise<void> {
  for (const name of await fs.readdir(backupDir)) {
    if (!name.startsWith("stoa-threads-") || !name.endsWith(UNFINISHED)) continue;
    for (const file of await fs.readdir(`${backupDir}/${name}`).catch(() => [] as string[])) {
      if (BACKUP_FILE_RE.test(file)) await fs.unlink(`${backupDir}/${name}/${file}`).catch(() => undefined);
    }
    await fs.rmdir(`${backupDir}/${name}`).catch(() => undefined);
  }
}

async function freeBackupPath(backupDir: string): Promise<string> {
  const base = `${backupDir}/stoa-threads-${backupStamp(new Date())}`;
  for (let n = 1; ; n++) {
    const path = n === 1 ? base : `${base}-${n}`;
    if (!(await fs.exists(path)) && !(await fs.exists(`${path}.json`))) return path;
  }
}

let backupQueue: Promise<unknown> = Promise.resolve();

/**
 * Writes a backup of all threads into `${dataDir}/backups/`, reading one at a time those that are
 * not in memory. It gets its final name once it is complete, and never replaces another backup.
 */
export function saveThreadsBackupFile(sessions: Session[], customDataDir?: string): Promise<ThreadsBackup> {
  const run = backupQueue.then(() => writeThreadsBackup(sessions, customDataDir));
  backupQueue = run.catch(() => undefined);
  return run;
}

async function writeThreadsBackup(sessions: Session[], customDataDir?: string): Promise<ThreadsBackup> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) throw new Error("Data directory unavailable");
  const backupDir = `${dataDir}/backups`;
  await fs.mkdir(backupDir, { recursive: true });
  await removeUnfinishedBackups(backupDir);
  const path = await freeBackupPath(backupDir);
  const unfinished = `${path}${UNFINISHED}`;
  await fs.mkdir(unfinished);
  try {
    const exportedAt = new Date().toISOString();
    const parts: BackupList["parts"] = [];
    let waiting = "";
    const flush = async (upTo: number) => {
      let at = 0;
      while (waiting.length - at > upTo) {
        const piece = writablePiece(waiting, at);
        const file = `${String(parts.length + 1).padStart(4, "0")}.part`;
        await fs.writeFile(`${unfinished}/${file}`, piece);
        parts.push({ file, chars: piece.length });
        at += piece.length;
      }
      waiting = waiting.slice(at);
    };

    waiting = `${JSON.stringify({ app: "Stoa", formatVersion: 1, exportedAt }).slice(0, -1)},"sessions":[`;
    const unreadable: string[] = [];
    let count = 0;
    for (const session of sessions) {
      const loaded = await readableThread(session, dataDir);
      if (!loaded) {
        unreadable.push(session.title);
        continue;
      }
      // A thread per line, so that a large backup can be read piece by piece
      waiting += `${count === 0 ? "" : ","}\n${JSON.stringify(loaded)}`;
      count++;
      await flush(WRITE_LIMIT);
    }
    waiting += `\n],${JSON.stringify({ threadCount: count, unreadable }).slice(1)}`;
    await flush(0);

    if (parts.length === 1) {
      await fs.rename(`${unfinished}/${parts[0].file}`, `${path}.json`);
      await fs.rmdir(unfinished).catch(() => undefined);
      return { path: `${path}.json`, count, unreadable };
    }
    const list: BackupList = { app: "Stoa", formatVersion: 2, exportedAt, threadCount: count, unreadable, parts };
    await fs.writeFile(`${unfinished}/${BACKUP_LIST}`, JSON.stringify(list, null, 2));
    await fs.rename(unfinished, path);
    return { path, count, unreadable };
  } catch (err) {
    await removeUnfinishedBackups(backupDir).catch(() => undefined);
    throw err;
  }
}

/** A file of the backup is missing, cut off or may not be read. */
export class IncompleteBackupError extends Error {}

/**
 * Reads a backup in one file, or a larger one of which `path` is the folder or any file in it.
 * Throws rather than return only some of its threads.
 */
export async function readThreadsBackup(path: string): Promise<Session[]> {
  const isFolder = await fs.stat(path).then((s) => s.isDirectory());
  const folder = isFolder ? path.replace(/[\\/]+$/, "") : path.replace(/[\\/][^\\/]*$/, "");
  const name = isFolder ? "" : path.slice(folder.length + 1);
  if (folder.endsWith(UNFINISHED)) throw new IncompleteBackupError("The backup was never finished");
  if (!isFolder && !BACKUP_FILE_RE.test(name)) return parseThreadsBackupJson(await fs.readFile(path, "utf8"));

  let rawList: string;
  try {
    rawList = await fs.readFile(`${folder}/${BACKUP_LIST}`, "utf8");
  } catch {
    throw new IncompleteBackupError(`No ${BACKUP_LIST}`);
  }
  const list = JSON.parse(rawList) as Partial<BackupList>;
  // A backup in one file that was given this name
  if (!Array.isArray(list.parts)) return parseThreadsBackupJson(rawList);
  return readBackupParts(folder, list);
}

async function readBackupParts(folder: string, { parts = [], threadCount }: Partial<BackupList>): Promise<Session[]> {
  const out: Session[] = [];
  let threads = 0;
  let rest = "";
  for (const { file, chars } of parts) {
    if (!BACKUP_FILE_RE.test(file)) throw new Error("Invalid Stoa thread backup format");
    const text = await fs.readFile(`${folder}/${file}`, "utf8").catch(() => null);
    if (text?.length !== chars) throw new IncompleteBackupError(`Missing or damaged: ${file}`);
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      // The first line is what surrounds the list, and has no thread in it
      if (line.endsWith('"sessions":[')) continue;
      const session = sessionFromBackup(JSON.parse(line.endsWith(",") ? line.slice(0, -1) : line));
      threads++;
      if (session) out.push(session);
    }
  }
  if (threads !== threadCount) throw new IncompleteBackupError("Not all threads are in it");
  return out;
}

/**
 * Prunes unpinned threads older than `maxAgeDays` while always preserving
 * pinned threads and the currently active thread.
 */
export function pruneOldUnpinnedThreads(
  sessions: Session[],
  maxAgeDays = 30,
  activeSessionId?: string,
  now = Date.now(),
): { kept: Session[]; removedIds: string[]; removedCount: number } {
  const cutoff = now - maxAgeDays * 24 * 60 * 60_000;
  const kept: Session[] = [];
  const removedIds: string[] = [];
  for (const s of sessions) {
    // What is in a copy is not merged yet
    const isProtected = Boolean(s.pinned) || s.id === activeSessionId || s.workCopy !== undefined;
    const ts = s.updatedAt ?? now;
    if (!isProtected && ts < cutoff) {
      removedIds.push(s.id);
    } else {
      kept.push(s);
    }
  }
  return { kept, removedIds, removedCount: removedIds.length };
}

/**
 * Summarizes read-only external GGUF caches (HuggingFace, LM Studio, Ollama,
 * llama.cpp) by source so users can see total external disk footprint without
 * Stoa ever mutating third-party app data.
 */
export async function summarizeExternalModelCaches(
  ggufs: DiscoveredGguf[],
): Promise<ExternalCacheGroup[]> {
  const external = ggufs.filter((g) => g.source !== "Stoa");
  if (external.length === 0) return [];
  const map = new Map<string, { bytes: number; count: number }>();
  await Promise.all(
    external.map(async (g) => {
      const st = await fs.stat(g.path).catch(() => null);
      const size = st?.isFile() ? st.size : 0;
      const cur = map.get(g.source) ?? { bytes: 0, count: 0 };
      cur.bytes += size;
      cur.count += 1;
      map.set(g.source, cur);
    }),
  );
  return Array.from(map.entries())
    .map(([source, v]) => ({ source, bytes: v.bytes, count: v.count }))
    .sort((a, b) => b.bytes - a.bytes);
}

const EXTRA_CREDENTIAL_SLOTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "web-search", label: "Web Search API (Tavily / Brave)" },
  { id: "remote-desktop-pair", label: "Mobile Companion Pairing" },
  { id: "gateway-credentials", label: "Desktop Gateway & Companion Secrets" },
  { id: "google-gmail", label: "Google Gmail Session" },
  { id: "custom-relay-url", label: "Relay URL" },
  { id: "push-address", label: "Lock Screen Alerts Address" },
  { id: "screen-sharing-rfb", label: "macOS Screen Sharing (Lock-Screen Unlock)" },
];

async function listMcpCredentialSlots(customDataDir?: string): Promise<Array<{ id: string; label: string }>> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return [];
  try {
    const raw = await fs.readFile(`${dataDir}/mcp.json`, "utf8");
    const parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
    const names = Object.keys(parsed?.mcpServers ?? {});
    return await Promise.all(
      names.map(async (name) => ({
        id: `mcp-server-${(await sha256Hex(name)).slice(0, 32)}`,
        label: `MCP: ${name}`,
      })),
    );
  } catch {
    return [];
  }
}

/**
 * Lists which credential slots currently hold a non-empty secret in OS Keychain
 * or mobile sandbox storage without returning any secret values.
 */
export async function inspectStoredCredentials(): Promise<StoredCredentialEntry[]> {
  const mcpSlots = await listMcpCredentialSlots();
  const slots: Array<{ id: string; label: string }> = [
    ...CLOUD_PROVIDERS.map((p) => ({ id: p.id, label: p.label })),
    ...EXTRA_CREDENTIAL_SLOTS,
    ...mcpSlots,
  ];
  const checked = await Promise.all(
    slots.map(async (slot) => {
      const val = await loadCloudApiKeySecure(slot.id).catch(() => "");
      return val.trim().length > 0 ? slot : null;
    }),
  );
  return checked.filter((x): x is StoredCredentialEntry => x !== null);
}

/**
 * Clears all stored API keys, search keys, relay URLs, MCP server tokens, and pairing tokens from
 * OS Keychain / mobile secure storage.
 */
export async function clearAllStoredCredentials(): Promise<number> {
  const [existing, mcpSlots] = await Promise.all([
    inspectStoredCredentials(),
    listMcpCredentialSlots(),
  ]);
  const ids = new Set<string>([
    ...existing.map((e) => e.id),
    ...CLOUD_PROVIDERS.map((p) => p.id),
    ...EXTRA_CREDENTIAL_SLOTS.map((e) => e.id),
    ...mcpSlots.map((m) => m.id),
  ]);
  await saveCloudApiKeySecure("");
  await Promise.all(Array.from(ids).map((id) => saveCloudApiKeySecure("", id)));
  return existing.length;
}

/**
 * Deletes pictures in `${dataDir}/attachments` that no thread and no composer shows any more and
 * that are older than `graceMs`.
 */
export async function cleanupOrphanAttachments(
  customDataDir?: string,
  opts?: { graceMs?: number; now?: number },
): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };

  const attachments = await scanFlatDir(`${dataDir}/attachments`, (name) => attachmentOfFile(name) !== null);
  if (attachments.files.length === 0) return { freedBytes: 0, removedFiles: 0 };

  // Filter by grace period FIRST so startups with no stale attachments skip reading every thread JSONL
  const now = opts?.now ?? Date.now();
  const graceMs = opts?.graceMs ?? 24 * 60 * 60_000;
  const cutoff = now - graceMs;
  const stale = attachments.files.filter((f) => f.mtimeMs < cutoff);
  if (stale.length === 0) return { freedBytes: 0, removedFiles: 0 };

  // Without knowing what is in use nothing may go
  const referenced = await referencedAttachments(dataDir).catch(() => null);
  if (!referenced || (await isSavedByNewerVersion(dataDir).catch(() => true))) return { freedBytes: 0, removedFiles: 0 };

  const orphans = stale.filter((f) => !referenced.has(attachmentOfFile(f.name) ?? ""));
  return unlinkScannedFiles(orphans);
}

/**
 * Deletes parts in `${dataDir}/threads` that no thread names and that are older than `graceMs`: the
 * app ended while it saved or deleted a large thread, or an earlier version deleted one.
 */
export async function cleanupUnusedThreadParts(
  customDataDir?: string,
  opts?: { graceMs?: number; now?: number },
): Promise<CleanupOutcome> {
  const nothing = { freedBytes: 0, removedFiles: 0 };
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return nothing;
  const parts = await scanFlatDir(`${dataDir}/threads`, isThreadPartOrLeftover);
  if (parts.files.length === 0) return nothing;
  // Filter by grace period FIRST so startups with no old parts skip scanning every thread file
  const cutoff = (opts?.now ?? Date.now()) - (opts?.graceMs ?? 24 * 60 * 60_000);
  const stale = parts.files.filter((f) => f.mtimeMs < cutoff);
  if (stale.length === 0) return nothing;
  // Without knowing what is in use nothing may go
  const named = await namedThreadParts(`${dataDir}/threads`).catch(() => null);
  if (!named || (await isSavedByNewerVersion(dataDir).catch(() => true))) return nothing;
  return unlinkScannedFiles(stale.filter((f) => !named.has(f.name)));
}

const KEPT_SESSION_SLOTS = 3;

/**
 * Background startup maintenance: evicts stale KV cache snapshots (> 14 days) and all but the
 * newest `KEPT_SESSION_SLOTS` of those kept per conversation, leftover temp artifact HTML previews (> 7 days), orphaned image attachments and unused parts of threads (> 24h)
 * so disk usage stays bounded.
 */
export async function runStartupStorageMaintenance(
  customDataDir?: string,
  customTmpDir?: string,
  opts?: { kvMaxAgeMs?: number; artifactMaxAgeMs?: number; attachmentGraceMs?: number; undoMaxAgeMs?: number },
): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };

  const now = Date.now();
  const kvCutoff = now - (opts?.kvMaxAgeMs ?? 14 * 24 * 60 * 60_000);
  const artifactCutoff = now - (opts?.artifactMaxAgeMs ?? 7 * 24 * 60 * 60_000);
  const undoCutoff = now - (opts?.undoMaxAgeMs ?? 7 * 24 * 60 * 60_000);
  const tempCutoff = now - (opts?.attachmentGraceMs ?? 24 * 60 * 60_000);

  const [kvSlots, artifactsPreview, cliTmp, undoFiles, tmpArtifacts, orphanResult, partsResult] = await Promise.all([
    scanFlatDir(`${dataDir}/kv-slots`),
    scanDirRecursive(`${dataDir}/artifacts-preview`, 3),
    scanDirRecursive(`${dataDir}/tmp`, 3),
    scanFlatDir(`${dataDir}/undo`),
    customTmpDir !== undefined || isDesktopPlatform()
      ? scanTempArtifactHtmls(customTmpDir)
      : Promise.resolve({ bytes: 0, count: 0, files: [] }),
    // A save in between could move a picture from the composer to its thread
    betweenSaves(() => cleanupOrphanAttachments(dataDir, { graceMs: opts?.attachmentGraceMs, now })),
    betweenSaves(() => cleanupUnusedThreadParts(dataDir, { graceMs: opts?.attachmentGraceMs, now })),
  ]);

  const newestSessionSlots = new Set(
    kvSlots.files
      .filter((f) => f.name.startsWith(SESSION_SLOT_PREFIX))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, KEPT_SESSION_SLOTS),
  );
  const stale = [
    ...kvSlots.files.filter(
      (f) =>
        f.mtimeMs < kvCutoff || (f.name.startsWith(SESSION_SLOT_PREFIX) && !newestSessionSlots.has(f)),
    ),
    ...artifactsPreview.files.filter((f) => f.mtimeMs < artifactCutoff),
    ...cliTmp.files.filter((f) => f.mtimeMs < tempCutoff),
    ...undoFiles.files.filter((f) => f.mtimeMs < undoCutoff),
    ...tmpArtifacts.files.filter((f) => f.mtimeMs < artifactCutoff),
  ];
  const staleResult = await unlinkScannedFiles(stale);
  // Remove stale empty subdirs in `${dataDir}/tmp` and `${dataDir}/backups/*.incomplete`
  for (const parent of [`${dataDir}/tmp`, `${dataDir}/backups`]) {
    const entries = await fs.readdir(parent).catch(() => [] as string[]);
    for (const name of entries) {
      if (parent.endsWith("/backups") && !name.endsWith(UNFINISHED)) continue;
      const full = `${parent}/${name}`;
      const st = await fs.lstat(full).catch(() => null);
      if (!st) continue;
      if (st.isSymbolicLink() && st.mtimeMs < tempCutoff) {
        await fs.unlink(full).catch(() => undefined);
      } else if (st.isDirectory() && st.mtimeMs < tempCutoff) {
        await removeTree(full, 3);
      }
    }
  }
  return {
    freedBytes: staleResult.freedBytes + orphanResult.freedBytes + partsResult.freedBytes,
    removedFiles: staleResult.removedFiles + orphanResult.removedFiles + partsResult.removedFiles,
  };
}
