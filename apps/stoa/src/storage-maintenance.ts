import * as fs from "fs/promises";
import process from "process";
import { sha256Hex } from "./gateway-credentials";
import { CLOUD_PROVIDERS } from "./inference/cloud-presets";
import type { DiscoveredGguf } from "./inference/engine";
import { SESSION_SLOT_PREFIX } from "./inference/kv-cache";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";
import { isDesktopPlatform } from "./platform";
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
): Promise<{ bytes: number; count: number; files: Array<{ path: string; size: number }> }> {
  const files: Array<{ path: string; size: number }> = [];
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
      const st = await fs.stat(full).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) {
        await walk(full, depth - 1);
      } else if (st.isFile()) {
        bytes += st.size;
        files.push({ path: full, size: st.size });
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
    scanFlatDir(`${dataDir}/undo`),
    scanFlatDir(`${dataDir}/composer`),
    customTmpDir !== undefined || isDesktopPlatform()
      ? scanTempArtifactHtmls(customTmpDir)
      : Promise.resolve({ bytes: 0, count: 0, files: [] }),
    scanFlatDir(`${dataDir}/models`),
    scanDirRecursive(`${dataDir}/runtime`, 4),
    scanFlatDir(`${dataDir}/threads`, (name) => name.endsWith(".jsonl")),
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
  const tempCacheBytes = voice.bytes + spills.bytes + traces.bytes + tmpArtifacts.bytes;
  const tempCacheCount = voice.count + spills.count + traces.count + tmpArtifacts.count;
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
    threadsCount: threads.count,
    reclaimableBytes,
    totalBytes,
  };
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

  const [kvSlots, voice, spills, traces, tmpArtifacts] = await Promise.all([
    scanFlatDir(`${dataDir}/kv-slots`),
    scanFlatDir(`${dataDir}/voice`),
    scanFlatDir(`${dataDir}/spills`),
    scanFlatDir(`${dataDir}/traces`),
    customTmpDir !== undefined || isDesktopPlatform()
      ? scanTempArtifactHtmls(customTmpDir)
      : Promise.resolve({ bytes: 0, count: 0, files: [] }),
  ]);

  return unlinkScannedFiles([
    ...kvSlots.files,
    ...voice.files,
    ...spills.files,
    ...traces.files,
    ...tmpArtifacts.files,
  ]);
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
  const out: Session[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<Session>;
    if (typeof rec.id !== "string" || !rec.id.trim() || !Array.isArray(rec.messages)) continue;
    const validMsgs = rec.messages.filter(
      (m): m is Session["messages"][number] =>
        Boolean(
          m &&
            typeof m === "object" &&
            typeof m.id === "string" &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string",
        ),
    );
    out.push({
      ...rec,
      id: rec.id.trim(),
      title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "Imported Thread",
      messages: validMsgs,
      messagesLoaded: true,
      updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
    });
  }
  return out;
}

/**
 * Writes a dated JSON backup of all threads into `${dataDir}/backups/`.
 */
export async function saveThreadsBackupFile(
  sessions: Session[],
  customDataDir?: string,
): Promise<string> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) throw new Error("Data directory unavailable");
  const backupDir = `${dataDir}/backups`;
  await fs.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const target = `${backupDir}/stoa-threads-${stamp}.json`;
  await fs.writeFile(target, exportAllThreadsBackup(sessions));
  return target;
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
    const isProtected = Boolean(s.pinned) || s.id === activeSessionId;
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

const ATTACHMENT_REF_RE = /attachment:\/\/([a-zA-Z0-9_-]+\.b64)/g;

/**
 * Garbage-collects orphaned externalized image attachments (`${dataDir}/attachments/*.b64`)
 * that are no longer referenced by any persisted thread JSONL file and are older than `graceMs`.
 */
export async function cleanupOrphanAttachments(
  customDataDir?: string,
  opts?: { graceMs?: number; now?: number },
): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };

  const attachments = await scanFlatDir(`${dataDir}/attachments`, (name) => name.endsWith(".b64"));
  if (attachments.files.length === 0) return { freedBytes: 0, removedFiles: 0 };

  const threads = await scanFlatDir(`${dataDir}/threads`, (name) => name.endsWith(".jsonl"));
  const referenced = new Set<string>();
  for (const tf of threads.files) {
    try {
      const content = await fs.readFile(tf.path, "utf8");
      if (!content.includes("attachment://")) continue;
      for (const m of content.matchAll(ATTACHMENT_REF_RE)) {
        if (m[1]) referenced.add(m[1]);
      }
    } catch {
      // If any thread file cannot be read, bail out safely to avoid deleting live attachments
      return { freedBytes: 0, removedFiles: 0 };
    }
  }

  const now = opts?.now ?? Date.now();
  const graceMs = opts?.graceMs ?? 24 * 60 * 60_000;
  const cutoff = now - graceMs;
  const orphans = attachments.files.filter(
    (f) => !referenced.has(f.name) && f.mtimeMs < cutoff,
  );
  return unlinkScannedFiles(orphans);
}

const KEPT_SESSION_SLOTS = 3;

/**
 * Background startup maintenance: evicts stale KV cache snapshots (> 14 days) and all but the
 * newest `KEPT_SESSION_SLOTS` of those kept per conversation, leftover temp artifact HTML previews (> 7 days), and orphaned image attachments (> 24h)
 * so disk usage stays bounded.
 */
export async function runStartupStorageMaintenance(
  customDataDir?: string,
  customTmpDir?: string,
  opts?: { kvMaxAgeMs?: number; artifactMaxAgeMs?: number; attachmentGraceMs?: number },
): Promise<CleanupOutcome> {
  const dataDir = resolveDataDir(customDataDir);
  if (!dataDir) return { freedBytes: 0, removedFiles: 0 };

  const now = Date.now();
  const kvCutoff = now - (opts?.kvMaxAgeMs ?? 14 * 24 * 60 * 60_000);
  const artifactCutoff = now - (opts?.artifactMaxAgeMs ?? 7 * 24 * 60 * 60_000);

  const [kvSlots, tmpArtifacts, orphanResult] = await Promise.all([
    scanFlatDir(`${dataDir}/kv-slots`),
    customTmpDir !== undefined || isDesktopPlatform()
      ? scanTempArtifactHtmls(customTmpDir)
      : Promise.resolve({ bytes: 0, count: 0, files: [] }),
    cleanupOrphanAttachments(dataDir, { graceMs: opts?.attachmentGraceMs, now }),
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
    ...tmpArtifacts.files.filter((f) => f.mtimeMs < artifactCutoff),
  ];
  const staleResult = await unlinkScannedFiles(stale);
  return {
    freedBytes: staleResult.freedBytes + orphanResult.freedBytes,
    removedFiles: staleResult.removedFiles + orphanResult.removedFiles,
  };
}
