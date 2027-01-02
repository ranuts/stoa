import { workCopies } from "./harness/work-copy";
import * as fs from "fs/promises";
import {
  atomicWriteText,
  attachmentFileOf,
  attachmentNamesIn,
  belongsInFile,
  deleteStoredThread,
  deleteUnusedAttachments,
  externalizeImages,
  externalizeMessageImages,
  hydrateImages,
  hydrateMessageImages,
  isLeftInFile,
  readStoredThread,
  SAFE_CHARS,
  type StoredLines,
  type ThreadPart,
  writeStoredThread,
} from "./attachment-files";
import { Storage } from "nsh";
import process from "process";
import { CLOUD_PROVIDERS, DEFAULT_CLOUD } from "./inference/cloud-presets";
import type { CustomSkill } from "./commands";
import type { SpecMode } from "./inference/engine";
import type { ContextMode } from "./inference/fit";
import { deleteThreadBackups } from "./harness/hitl";
import { type Locale, tr } from "./i18n";
import type { ModelSpec } from "./inference/models";
import type { AttachedDocument } from "./harness/rag";
import type { TaskRecord } from "./schedule";
import type { ThemePreference } from "./theme";
import { sanitizeSlug } from "./platform";
import type { SearchApiProvider } from "./web";
import { hasFailed } from "./task-state";
import type {
  ChatMessage,
  CloudConfig,
  EngineBackend,
  ImageAttachment,
  MemoryItem,
  ReasoningEffort,
  RouteTarget,
  Session,
  WorkCopy,
} from "./types";

/** What a message sent during a reply does: join the work, wait for its end, or stop it. */
export type MidStreamBehavior = "supplement" | "queue" | "steer";
export type DoneAlert = "never" | "background" | "always";
/** How the steps of a reply are shown; "auto" opens them only while it works. */
export type ProcessView = "auto" | "open" | "closed";

export interface PersistedSettings {
  locale?: Locale;
  themePref?: ThemePreference;
  baseUrl: string;
  routeTarget: RouteTarget;
  engineBackend: EngineBackend;
  cloud: Omit<CloudConfig, "apiKey">;
  activePresetId: string;
  customSystemPrompt?: string;
  workspaceDir?: string;
  customModels?: ModelSpec[];
  lastModelId?: string;
  autoStartModel?: boolean;
  gatewayAutoStart?: boolean;
  phoneAccess?: boolean;
  phoneScreenControl?: boolean;
  backgroundMode?: boolean;
  cloudVoice?: boolean;
  webSearchEnabled?: boolean;
  chromeMcpAutoConnect?: boolean;
  simulatorEnabled?: boolean;
  searchApiProvider?: SearchApiProvider;
  isReadonlyFromPhone?: boolean;
  permissionMode?: "ask" | "readonly" | "auto";
  /** The mode picked for each CLI. */
  cliModes?: Record<string, string>;
  /** The mode each CLI last said that its user configured. */
  cliOwnModes?: Partial<Record<string, string>>;
  midStreamBehavior?: MidStreamBehavior;
  notifyDone?: DoneAlert;
  notifyApproval?: boolean;
  notifyQuestion?: boolean;
  processView?: ProcessView;
  cloudProviderUrls?: Record<string, string>;
  cloudProviderModels?: Record<string, string[]>;
  providerFailoverOrder?: string[];
  temperature?: number;
  maxTokens?: number;
  customSkills?: CustomSkill[];
  memories?: MemoryItem[];
  scheduledTasks?: TaskRecord[];
  enableThinking: boolean;
  reasoningEffort?: ReasoningEffort;
  cachePrompt: boolean;
  contextMode: ContextMode;
  cpuMoeOffload: boolean;
  ecoMode: boolean;
  idleUnloadMins: number;
  specMode: SpecMode;
  autoRoute: boolean;
  localRag: boolean;
  strictJson: boolean;
  toolsEnabled: boolean;
}

/** What is typed or attached in a thread. Documents stay attached after sending. */
export interface ComposerInput {
  draft: string;
  docs: AttachedDocument[];
  images: ImageAttachment[];
}

export interface PersistedState {
  sessions: Session[];
  activeSessionId: string;
  /** By thread; those with nothing typed or attached are left out. */
  composer: Record<string, ComposerInput>;
  /** Names of attachments that could not be read back, by thread. */
  lostAttachments?: Record<string, string[]>;
  /** Ephemeral IDs of sessions actively streaming right now (not written to index.json). */
  streamingSessionIds?: readonly string[];
  settings: PersistedSettings;
}

interface ThreadMeta {
  id: string;
  title: string;
  updatedAt?: number;
  pinned?: boolean;
  workspaceDir?: string;
  workCopy?: WorkCopy;
  forkOriginCount?: number;
  compactedThroughId?: string;
  cliSessionIds?: Session["cliSessionIds"];
  cliSyncedIds?: Session["cliSyncedIds"];
  failed?: boolean;
  /** Only from versions that had no file for drafts. */
  draft?: string;
  /** Names of what is in the thread's attachment file, to know when that file is lost. */
  attached?: string[];
}

/** Raise it only when an earlier version would lose or misread what is saved: that version then stops saving. */
const INDEX_VERSION = 2;

const isNewerIndex = (index: { version?: unknown }): boolean => Number(index.version) > INDEX_VERSION;

/** Whether a later version saved the data, which may then refer to files in ways unknown here. */
export async function isSavedByNewerVersion(dataDir: string): Promise<boolean> {
  const idxPath = `${dataDir}/index.json`;
  if (!(await fs.exists(idxPath))) return false;
  return isNewerIndex(JSON.parse(await fs.readFile(idxPath, "utf8")) as { version?: unknown });
}

interface PersistedIndex {
  version: number;
  activeSessionId: string;
  threads: ThreadMeta[];
  /** Off the list, but their files are only deleted once that cannot be undone. */
  deleted?: string[];
  settings: PersistedSettings;
}

export type StorageProblem =
  | "save-failed"
  | "thread-too-large"
  | "read-failed"
  | "newer-version"
  | "index-recovered"
  | "index-restored";
/** `titles` names the threads that a problem is about, if it is only about some. */
type StorageProblemListener = (problem: StorageProblem, titles?: string) => void;

let storageProblemListener: StorageProblemListener | null = null;
// Set when existing data could not be read, or not fully understood: saving would lose it.
let writesBlocked = false;
/** What is saved could not be read, so nothing is written over it. */
export const isStorageBlocked = () => writesBlocked;
/** Settings of a later version, kept so that going back to it finds them again. */
let unknownSettings: Record<string, unknown> = {};

/** Registers the UI callback told about storage failures that would otherwise be silent. */
export function onStorageProblem(listener: StorageProblemListener | null): void {
  storageProblemListener = listener;
}

const deletedThreads = new Set<string>();

/** Marks threads whose files are still there, so that they do not count as lost after an early end of the app. */
export function markThreadsDeleted(ids: string[], isDeleted: boolean): void {
  let hasRestored = false;
  for (const id of ids) {
    if (isDeleted) deletedThreads.add(id);
    else hasRestored = deletedThreads.delete(id) || hasRestored;
  }
  if (hasRestored) threadsRestoredListener?.();
}

let threadsRestoredListener: (() => void) | null = null;
/** The index on disk still names a restored thread as deleted, so it has to be saved at once. */
export function onThreadsRestored(listener: (() => void) | null): void {
  threadsRestoredListener = listener;
}

let threadDeletedListener: ((id: string) => void) | null = null;

/** Registers what else is to be deleted once a thread is gone for good. */
export function onThreadDeleted(listener: ((id: string) => void) | null): void {
  threadDeletedListener = listener;
}

function indexFilePath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/index.json` : null;
}

function threadsDirPath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/threads` : null;
}

const safeThreadName = sanitizeSlug;

const safeThreadFile = (id: string) => `${safeThreadName(id)}.jsonl`;

/** The documents and images attached in the composer of a thread. */
const composerFile = (dataDir: string, id: string) => `${dataDir}/composer/${safeThreadName(id)}.json`;

function attachedNames(input: ComposerInput | undefined): string[] | undefined {
  const names = [...(input?.docs ?? []), ...(input?.images ?? [])].map((a) => a.name);
  return names.length > 0 ? names : undefined;
}

/** Up to 0.1.5 Stoa's own permission also limited CLIs; who had set such a limit keeps it. */
const onlyTexts = (saved: object): Record<string, string> =>
  Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === "string"));

function savedCliModes(saved?: Partial<PersistedSettings> & { cliFollowsOwn?: boolean }): Record<string, string> {
  if (saved?.cliModes && typeof saved.cliModes === "object") return onlyTexts(saved.cliModes);
  if (saved?.permissionMode === "readonly") return { claude: "plan", agy: "plan", codex: "read-only" };
  const isAskChosen = saved?.permissionMode === "ask" && saved.cliFollowsOwn === false;
  return isAskChosen ? { claude: "default", agy: "default", codex: "read-only" } : {};
}

/** Google replaced Gemini CLI by Antigravity CLI, which has other model names. */
function withoutGeminiCli(saved?: Partial<PersistedSettings>): Partial<PersistedSettings> | undefined {
  if (!saved) return saved;
  const agy = CLOUD_PROVIDERS.find((p) => p.id === "agy-cli");
  const order = saved.providerFailoverOrder;
  const { "gemini-cli": oldUrl, ...urls } = saved.cloudProviderUrls ?? {};
  return {
    ...saved,
    ...(agy && saved.cloud?.baseUrl === "cli://gemini"
      ? { cloud: { baseUrl: agy.baseUrl, model: agy.defaultModel } }
      : {}),
    ...(agy && oldUrl ? { cloudProviderUrls: { "agy-cli": agy.baseUrl, ...urls } } : {}),
    ...(Array.isArray(order)
      ? { providerFailoverOrder: [...new Set(order.map((id) => (id === "gemini-cli" ? "agy-cli" : id)))] }
      : {}),
  };
}

function normalizeSettings(saved?: Partial<PersistedSettings>): PersistedSettings {
  const raw = withoutGeminiCli(saved);
  return {
    locale: raw?.locale,
    themePref: raw?.themePref,
    baseUrl: raw?.baseUrl ?? "http://127.0.0.1:8080",
    routeTarget: raw?.routeTarget ?? "local",
    engineBackend: raw?.engineBackend ?? "llama.cpp",
    cloud: {
      baseUrl: raw?.cloud?.baseUrl ?? DEFAULT_CLOUD.baseUrl,
      model: raw?.cloud?.model ?? DEFAULT_CLOUD.model,
    },
    activePresetId: raw?.activePresetId ?? "fast-9b",
    customSystemPrompt: raw?.customSystemPrompt ?? "",
    workspaceDir: raw?.workspaceDir ?? "",
    customModels: Array.isArray(raw?.customModels) ? raw.customModels : [],
    lastModelId: raw?.lastModelId ?? "",
    autoStartModel: raw?.autoStartModel ?? true,
    gatewayAutoStart: raw?.gatewayAutoStart ?? false,
    // Until this setting existed a running gateway always accepted phones, so keep paired ones connected
    phoneAccess: raw?.phoneAccess ?? false,
    phoneScreenControl: raw?.phoneScreenControl ?? false,
    backgroundMode: raw?.backgroundMode ?? true,
    cloudVoice: raw?.cloudVoice ?? false,
    webSearchEnabled: raw?.webSearchEnabled ?? true,
    chromeMcpAutoConnect: raw?.chromeMcpAutoConnect ?? false,
    simulatorEnabled: raw?.simulatorEnabled ?? false,
    searchApiProvider: raw?.searchApiProvider ?? "none",
    permissionMode: raw?.permissionMode ?? "ask",
    isReadonlyFromPhone: Boolean(raw?.isReadonlyFromPhone),
    cliModes: savedCliModes(raw),
    cliOwnModes: raw?.cliOwnModes && typeof raw.cliOwnModes === "object" ? onlyTexts(raw.cliOwnModes) : {},
    midStreamBehavior: raw?.midStreamBehavior ?? "supplement",
    notifyDone: raw?.notifyDone ?? "background",
    notifyApproval: raw?.notifyApproval ?? true,
    notifyQuestion: raw?.notifyQuestion ?? true,
    processView: raw?.processView ?? "auto",
    cloudProviderUrls:
      raw?.cloudProviderUrls && typeof raw.cloudProviderUrls === "object"
        ? raw.cloudProviderUrls
        : undefined,
    cloudProviderModels:
      raw?.cloudProviderModels && typeof raw.cloudProviderModels === "object"
        ? raw.cloudProviderModels
        : undefined,
    customSkills: Array.isArray(raw?.customSkills) ? raw.customSkills : undefined,
    memories: Array.isArray(raw?.memories) ? raw.memories : [],
    scheduledTasks: Array.isArray(raw?.scheduledTasks) ? raw.scheduledTasks : [],
    enableThinking: Boolean(raw?.enableThinking),
    reasoningEffort:
      raw?.reasoningEffort === "none" ||
      raw?.reasoningEffort === "low" ||
      raw?.reasoningEffort === "medium" ||
      raw?.reasoningEffort === "high" ||
      raw?.reasoningEffort === "xhigh"
        ? raw.reasoningEffort
        : raw?.enableThinking
          ? "high"
          : "none",
    cachePrompt: raw?.cachePrompt ?? true,
    contextMode: raw?.contextMode ?? "32k-q8",
    cpuMoeOffload: raw?.cpuMoeOffload ?? true,
    ecoMode: Boolean(raw?.ecoMode),
    idleUnloadMins: raw?.idleUnloadMins ?? 10,
    specMode: raw?.specMode ?? "ngram",
    autoRoute: raw?.autoRoute ?? true,
    localRag: raw?.localRag ?? true,
    strictJson: Boolean(raw?.strictJson),
    toolsEnabled: raw?.toolsEnabled ?? true,
    providerFailoverOrder: Array.isArray(raw?.providerFailoverOrder)
      ? raw.providerFailoverOrder.filter((x): x is string => typeof x === "string")
      : undefined,
    temperature: typeof raw?.temperature === "number" ? raw.temperature : undefined,
    maxTokens: typeof raw?.maxTokens === "number" ? raw.maxTokens : undefined,
  };
}

/** Settings of earlier versions that `normalizeSettings` has already turned into others. */
const RETIRED_SETTINGS = new Set(["cliFollowsOwn"]);

function settingsUnknownHere(saved: object | undefined): Record<string, unknown> {
  const known = normalizeSettings();
  return Object.fromEntries(Object.entries(saved ?? {}).filter(([key]) => !(key in known) && !RETIRED_SETTINGS.has(key)));
}

function parseThreadLines(raw: string): { messages: ChatMessage[]; corrupted: boolean } {
  const messages: ChatMessage[] = [];
  let corrupted = false;
  for (const line of raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      messages.push(JSON.parse(trimmed) as ChatMessage);
    } catch {
      corrupted = true;
    }
  }
  return { messages, corrupted };
}

interface LoadedThread {
  messages: ChatMessage[];
  /** The file already holds what saving these messages would write. */
  isIntact: boolean;
  /** Only for a thread in parts, to tell which of them a change leaves as they are. */
  stored?: Required<StoredLines>;
}

/** The lines of a thread in parts; undefined when they are not the ones its parts count. */
function linesInParts(text: string, messages: ChatMessage[], parts: ThreadPart[]): string[] | undefined {
  const lines = text.split("\n");
  // Nothing after the last part
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== messages.length || parts.reduce((sum, p) => sum + p.lines, 0) > lines.length) return undefined;
  return lines;
}

const liveCheckpointPath = (tDir: string, id: string): string => `${tDir}/${safeThreadName(id)}.live.json`;

/** Reads one thread. A missing file is an empty thread; an unreadable one throws. */
async function loadThreadMessages(
  dir: string,
  id: string,
  dataDir = process.dataDir,
): Promise<LoadedThread> {
  const file = `${dir}/${safeThreadFile(id)}`;
  if (!(await fs.exists(file))) return { messages: [], isIntact: false };
  const { text, parts } = await readStoredThread(file);
  const { messages, corrupted } = parseThreadLines(text);
  // Merge any crash-time in-flight streaming sidecar checkpoint.
  const liveFile = liveCheckpointPath(dir, id);
  let hasLiveSidecar = false;
  if (await fs.exists(liveFile).catch(() => false)) {
    const liveRaw = await fs.readFile(liveFile, "utf8").catch(() => "");
    const liveMsg = parseThreadLines(liveRaw).messages[0];
    if (liveMsg) {
      const idx = messages.findIndex((m) => m.id === liveMsg.id);
      if (idx >= 0) {
        // Only merge sidecar over an interrupted record; a finalized `.jsonl` message wins over a stale sidecar
        if (messages[idx].interrupted) {
          hasLiveSidecar = true;
          messages[idx] = liveMsg;
        }
      } else {
        hasLiveSidecar = true;
        messages.push(liveMsg);
      }
    }
  }
  // The next save drops unparsable lines, so keep the original next to it.
  if (corrupted) await keepCorruptThread(dir, safeThreadFile(id), parts);
  const lines = parts.length > 0 && !hasLiveSidecar ? linesInParts(text, messages, parts) : undefined;
  const isIntact =
    !corrupted &&
    !hasLiveSidecar &&
    (parts.length === 0 || lines !== undefined) &&
    !messages.some((m) => m.images?.some(belongsInFile));
  if (isIntact && lines) for (const [i, m] of messages.entries()) savedLines.set(m, lines[i]);
  return {
    messages: await hydrateMessageImages(messages, dataDir),
    isIntact,
    ...(lines ? { stored: { lines, parts } } : {}),
  };
}

async function keepCorruptThread(dir: string, name: string, parts: ThreadPart[]): Promise<void> {
  await fs.writeFile(`${dir}/${name}.corrupt-${Date.now().toString(36)}`, await fs.readFile(`${dir}/${name}`, "utf8"));
  for (const { file } of parts) {
    // Parts never change, so one copy is enough
    const copy = `${dir}/${file}.corrupt`;
    if (!(await fs.exists(copy))) await atomicWriteText(copy, await fs.readFile(`${dir}/${file}`, "utf8"), true);
  }
}

/** What each thread file holds. `lines` always reflects `.jsonl`/`.part` on disk; `sidecarLine` tracks `<id>.live.json`. */
const savedThreads = new Map<
  string,
  StoredLines & { messages: ChatMessage[]; isWritten?: boolean; sidecarLine?: string }
>();
// Counts what makes a read that is still under way say nothing about the files any more
let filesChanged = 0;

/** Threads kept in memory besides those in use. */
export const LOADED_THREAD_LIMIT = 12;
/** Number of recently active threads eagerly hydrated at launch; older threads load lazily on open. */
const EAGER_BOOT_THREADS = 3;

/** Whether the file holds exactly these messages, so that they can be read again. */
export const isThreadSaved = (id: string, messages: ChatMessage[]): boolean =>
  savedThreads.get(id)?.messages === messages;

/** Drops what is only kept to compare a loaded thread with its file. */
export const forgetSavedThread = (id: string): void => void savedThreads.delete(id);

/** Runs a task while nothing is being saved. */
export function betweenSaves<T>(task: () => Promise<T>): Promise<T> {
  const run = saveQueue.catch(() => undefined).then(task);
  saveQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Reads a thread that is about to be opened. */
export async function hydrateSessionMessages(
  id: string,
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const tDir = threadsDirPath(dataDir);
  if (!tDir) return [];
  const before = filesChanged;
  const { messages, isIntact, stored } = await loadThreadMessages(tDir, id, dataDir);
  const isCurrent = before === filesChanged && !savedThreads.get(id)?.isWritten;
  if (isIntact && isCurrent) savedThreads.set(id, { messages, ...stored });
  return messages;
}

/** Returns `sessions` with every lazily loaded thread read from disk. Rejects if one is unreadable or gone. */
export async function withLoadedMessages(sessions: Session[], dataDir = process.dataDir): Promise<Session[]> {
  const tDir = threadsDirPath(dataDir);
  const out: Session[] = [];
  for (const s of sessions) {
    if (s.messagesLoaded !== false) {
      out.push(s);
      continue;
    }
    if (tDir && !(await fs.exists(`${tDir}/${safeThreadFile(s.id)}`))) throw new Error(`No file for thread ${s.id}`);
    const messages = tDir ? (await loadThreadMessages(tDir, s.id, dataDir)).messages : [];
    out.push({ ...s, messages, messagesLoaded: true });
  }
  return out;
}

const WEB_STATE_STORAGE_KEY = "stoa.web.state.v2";

async function readThreadFile(file: string): Promise<{ messages: ChatMessage[]; updatedAt: number }> {
  const { messages } = parseThreadLines((await readStoredThread(file)).text);
  const stat = await fs.stat(file);
  return { messages, updatedAt: Number(stat.mtimeMs) || Date.now() };
}

/** Finds non-empty thread files the index no longer lists. */
async function recoverOrphanThreads(tDir: string, knownFiles: Set<string>): Promise<Session[]> {
  const names = await fs.readdir(tDir).catch(() => [] as string[]);
  const out: Session[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl") || knownFiles.has(name)) continue;
    try {
      const { messages, updatedAt } = await readThreadFile(`${tDir}/${name}`);
      if (messages.length === 0) continue;
      const firstUser = messages.find((m) => m.role === "user" && m.content.trim());
      out.push({
        id: name.slice(0, -".jsonl".length),
        title: firstUser?.content.trim().slice(0, 32) ?? "",
        updatedAt,
        messages: [],
        messagesLoaded: false,
      });
    } catch {
      // Unreadable orphan: leave the file untouched for a later attempt.
    }
  }
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** Moves an unparsable index aside. Returns false when the original could not be preserved. */
async function setAsideCorruptIndex(idxPath: string, raw: string): Promise<boolean> {
  try {
    await fs.writeFile(`${idxPath}.corrupt-${Date.now().toString(36)}`, raw);
    return true;
  } catch {
    return false;
  }
}

const indexBackupPath = (idxPath: string) => `${idxPath}.bak`;
let lastBackupJson = "";

/**
 * What the backup of the index holds: everything that cannot be read from the thread files again.
 * It leaves out what changes with every message, so it is seldom written and has no text of a
 * conversation in it.
 */
function backupJsonOf(index: Partial<PersistedIndex>): string {
  const { activeSessionId: _active, threads = [], ...rest } = index;
  return JSON.stringify({
    ...rest,
    threads: threads.map(({ draft: _draft, updatedAt: _updated, ...kept }) => kept),
  });
}

/** Only ever called with an index that was read or written without a problem. */
async function saveIndexBackup(idxPath: string, index: Partial<PersistedIndex>): Promise<void> {
  const json = backupJsonOf(index);
  if (json === lastBackupJson) return;
  try {
    await atomicWriteText(indexBackupPath(idxPath), json);
    lastBackupJson = json;
  } catch {
    // The next save tries again
  }
}

/** The index as its backup knows it, without threads whose file is gone; null without a usable backup. */
async function readIndexBackup(idxPath: string, tDir: string): Promise<Partial<PersistedIndex> | null> {
  let index: Partial<PersistedIndex> | null;
  try {
    index = JSON.parse(await fs.readFile(indexBackupPath(idxPath), "utf8")) as Partial<PersistedIndex> | null;
  } catch {
    return null;
  }
  if (!index || !Array.isArray(index.threads)) return null;
  const threads: ThreadMeta[] = [];
  for (const meta of index.threads) {
    const file = `${tDir}/${safeThreadFile(meta.id)}`;
    if (!(await fs.exists(file).catch(() => false))) continue;
    const updatedAt = await fs.stat(file).then((s) => Number(s.mtimeMs) || undefined).catch(() => undefined);
    threads.push({ ...meta, updatedAt });
  }
  return { ...index, threads };
}

export async function loadPersistedState(
  dataDir = process.dataDir,
): Promise<PersistedState | null> {
  writesBlocked = false;
  unknownSettings = {};
  lastSavedIndexJson = "";
  lastBackupJson = "";
  lastDraftsJson = "";
  deletedThreads.clear();
  savedThreads.clear();
  filesChanged++;
  lastSavedAttachments.clear();
  const idxPath = indexFilePath(dataDir);
  const tDir = threadsDirPath(dataDir);
  if (!idxPath || !tDir || !dataDir) {
    try {
      const raw = await Storage.getItem(WEB_STATE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0 || !parsed.settings) {
        return null;
      }
      return {
        sessions: parsed.sessions.map((s) => ({ ...s, messagesLoaded: true })),
        activeSessionId: parsed.activeSessionId ?? parsed.sessions[0].id,
        composer: parsed.composer ?? {},
        settings: normalizeSettings(parsed.settings),
      };
    } catch {
      return null;
    }
  }
  try {
    let parsed: Partial<PersistedIndex> = {};
    let hasIndexFile = false;
    let isDamaged = false;
    if (await fs.exists(idxPath)) {
      const raw = await fs.readFile(idxPath, "utf8");
      try {
        const value = JSON.parse(raw) as Partial<PersistedIndex> | null;
        if (!value || typeof value !== "object") throw new Error("Invalid index");
        parsed = value;
        hasIndexFile = true;
        lastSavedIndexJson = raw;
      } catch {
        isDamaged = true;
        if (!(await setAsideCorruptIndex(idxPath, raw))) {
          writesBlocked = true;
          storageProblemListener?.("read-failed");
          return null;
        }
      }
    }
    if (hasIndexFile && Array.isArray(parsed.threads) && !isNewerIndex(parsed)) {
      lastBackupJson = await fs.readFile(indexBackupPath(idxPath), "utf8").catch(() => "");
      await saveIndexBackup(idxPath, parsed);
    } else if (!hasIndexFile) {
      const backup = await readIndexBackup(idxPath, tDir);
      if (backup) {
        parsed = backup;
        hasIndexFile = true;
      }
      if (backup) storageProblemListener?.("index-restored");
      else if (isDamaged) storageProblemListener?.("index-recovered");
    }
    unknownSettings = settingsUnknownHere(parsed.settings);
    if (isNewerIndex(parsed)) {
      writesBlocked = true;
      storageProblemListener?.("newer-version");
    }
    const threads = Array.isArray(parsed.threads) ? parsed.threads : [];
    const listed = new Set(threads.map((t) => t.id));
    const deleted = (Array.isArray(parsed.deleted) ? parsed.deleted : []).filter((id) => !listed.has(id));
    const recovered = await recoverOrphanThreads(
      tDir,
      new Set([...listed, ...deleted].map(safeThreadFile)),
    );
    markThreadsDeleted(deleted, true);
    if (dataDir === process.dataDir && !writesBlocked) {
      for (const id of deleted) void deletePersistedThread(id);
      if (deleted.length > 0) void workCopies.removeCopiesOf(deleted).catch(() => undefined);
    }
    if (threads.length === 0 && recovered.length === 0) {
      if (hasIndexFile && parsed.settings) {
        return {
          sessions: [],
          activeSessionId: "",
          composer: {},
          settings: normalizeSettings(parsed.settings),
        };
      }
      return null;
    }
    const activeId = parsed.activeSessionId ?? threads[0]?.id ?? recovered[0].id;
    let unreadable = false;
    const drafts = await loadDrafts(dataDir);
    const composer: Record<string, ComposerInput> = {};
    const lostAttachments: Record<string, string[]> = {};
    const sessions = await Promise.all(
      threads.map(async ({ draft: earlierDraft = "", attached = [], ...meta }, i): Promise<Session> => {
        const draft = drafts ? (drafts[meta.id] ?? "") : earlierDraft;
        const files = attached.length > 0 ? await loadAttachments(dataDir, meta.id) : null;
        const lost = files ? files.lost : attached;
        if (lost.length > 0) lostAttachments[meta.id] = lost;
        if (draft || files?.docs.length || files?.images.length) {
          composer[meta.id] = { draft, docs: files?.docs ?? [], images: files?.images ?? [] };
        }
        const shouldEagerLoad = meta.id === activeId || i < EAGER_BOOT_THREADS;
        let messages: ChatMessage[] = [];
        if (shouldEagerLoad) {
          try {
            messages = await hydrateSessionMessages(meta.id, dataDir);
          } catch {
            unreadable = true;
            return { ...meta, messages: [], messagesLoaded: false, loadError: true };
          }
        }
        return {
          ...meta,
          messages,
          messagesLoaded: shouldEagerLoad,
        };
      }),
    );
    if (unreadable) storageProblemListener?.("read-failed");
    return {
      sessions: [...sessions, ...recovered],
      activeSessionId: activeId,
      composer,
      lostAttachments,
      settings: normalizeSettings(parsed.settings),
    };
  } catch {
    writesBlocked = true;
    storageProblemListener?.("read-failed");
    return null;
  }
}

type Attachments = Pick<ComposerInput, "docs" | "images">;
const NO_ATTACHMENTS: Attachments = { docs: [], images: [] };
interface LoadedAttachments extends Attachments {
  /** Names of pictures whose file has gone. */
  lost: string[];
}
const lastSavedAttachments = new Map<string, Attachments>();

/** Reads what was attached in a thread; null when that is no longer possible. */
async function loadAttachments(dataDir: string, id: string): Promise<LoadedAttachments | null> {
  try {
    const raw = await fs.readFile(composerFile(dataDir, id), "utf8");
    const { docs, images } = JSON.parse(raw) as Attachments;
    if (!Array.isArray(docs) || !Array.isArray(images)) return null;
    const read = await hydrateImages(images, dataDir);
    const shown = read.filter((img) => !isLeftInFile(img));
    // A picture still in the file itself is moved out with the next save
    if (!images.some(belongsInFile)) lastSavedAttachments.set(id, { docs, images: shown });
    return { docs, images: shown, lost: read.filter(isLeftInFile).map((img) => img.name) };
  } catch {
    return null;
  }
}

const draftsFile = (dataDir: string) => `${dataDir}/drafts.json`;
let lastDraftsJson = "";

/** Drafts change with every key, so they have a small file of their own. */
async function saveDrafts(dataDir: string, composer: PersistedState["composer"]): Promise<void> {
  const typed = Object.entries(composer).flatMap(([id, { draft }]) => (draft ? [[id, draft]] : []));
  const json = JSON.stringify(Object.fromEntries(typed));
  if (json === lastDraftsJson) return;
  await atomicWriteText(draftsFile(dataDir), json);
  lastDraftsJson = json;
}

/**
 * Persists only `drafts.json` without re-serializing `index.json` or scanning threads.
 * Returns `false` when filesystem storage is unavailable so callers can fall back to full save.
 */
export function saveDraftsOnly(
  drafts: Record<string, string>,
  dataDir = process.dataDir,
): Promise<boolean> {
  if (!dataDir || !indexFilePath(dataDir)) return Promise.resolve(false);
  let wrote = false;
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      if (writesBlocked) return;
      const json = JSON.stringify(drafts);
      if (json === lastDraftsJson) {
        wrote = true;
        return;
      }
      try {
        await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
        await atomicWriteText(draftsFile(dataDir), json);
        lastDraftsJson = json;
        wrote = true;
      } catch {
        // Next full save will retry
      }
    });
  return saveQueue.then(() => wrote);
}

/** Null without a readable file, as after an update from a version that had none. */
async function loadDrafts(dataDir: string): Promise<Record<string, string> | null> {
  try {
    const raw = await fs.readFile(draftsFile(dataDir), "utf8");
    const drafts = JSON.parse(raw) as Record<string, string> | null;
    if (!drafts || typeof drafts !== "object") return null;
    lastDraftsJson = raw;
    return drafts;
  } catch {
    return null;
  }
}

/**
 * Attachments can be large, so their file is only written when they change.
 * Resolves with the pictures that are no longer attached.
 */
async function saveAttachments(dataDir: string, id: string, input: Attachments): Promise<string[]> {
  const last = lastSavedAttachments.get(id) ?? NO_ATTACHMENTS;
  const { docs, images } = input;
  const file = composerFile(dataDir, id);
  if (docs.length === 0 && images.length === 0) {
    if (last.docs.length > 0 || last.images.length > 0) await fs.unlink(file).catch(() => undefined);
  } else if (last.docs !== docs || last.images !== images) {
    await fs.mkdir(`${dataDir}/composer`, { recursive: true });
    await atomicWriteText(file, JSON.stringify({ docs, images: await externalizeImages(images, dataDir) }));
  }
  lastSavedAttachments.set(id, { docs, images });
  if (last.images === images) return [];
  return last.images.filter((img) => belongsInFile(img) && !images.includes(img)).map(attachmentFileOf);
}

let lastSavedIndexJson = "";
let saveQueue: Promise<void> = Promise.resolve();

const threadText = (path: string): Promise<string> => readStoredThread(path).then((t) => t.text, () => "");

/** For each tool call that a saved thread still contains, the name of that thread. */
async function threadsShowing(tDir: string, toolCallIds: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const name of await fs.readdir(tDir).catch(() => [] as string[])) {
    if (found.size === toolCallIds.length) break;
    if (!name.endsWith(".jsonl")) continue;
    const raw = await threadText(`${tDir}/${name}`);
    for (const id of toolCallIds) if (raw.includes(`"${id}"`)) found.set(id, name.slice(0, -".jsonl".length));
  }
  return found;
}

/**
 * Deletes everything kept for a removed session (messages, attachments, undo backups, engine cache)
 * so deleted conversations never linger on disk. Serialized on `saveQueue` to
 * prevent an in-flight save from recreating a deleted thread file.
 */
export function deletePersistedThread(id: string): Promise<void> {
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      if (writesBlocked) return;
      savedThreads.delete(id);
      filesChanged++;
      lastSavedAttachments.delete(id);
      const tDir = threadsDirPath();
      if (!tDir || !process.dataDir) return;
      threadDeletedListener?.(id);
      const file = `${tDir}/${safeThreadFile(id)}`;
      const composer = composerFile(process.dataDir, id);
      const pictures = attachmentNamesIn(await fs.readFile(composer, "utf8").catch(() => ""));
      await fs.unlink(composer).catch(() => undefined);
      await fs.unlink(liveCheckpointPath(tDir, id)).catch(() => undefined);
      pictures.push(...(await deleteStoredThread(tDir, safeThreadName(id))));
      if (!(await fs.exists(file).catch(() => true))) deletedThreads.delete(id);
      await deleteUnusedAttachments(process.dataDir, pictures);
      await deleteThreadBackups(id, (toolCallIds) => threadsShowing(tDir, toolCallIds));
    });
  return saveQueue;
}

// Messages are replaced, never changed in place, so the line of one stays right
const savedLines = new WeakMap<ChatMessage, string>();

function lineOf(message: ChatMessage): string {
  const known = savedLines.get(message);
  if (known !== undefined) return known;
  const line = JSON.stringify(message);
  savedLines.set(message, line);
  return line;
}

export function savePersistedState(
  state: PersistedState,
  dataDir = process.dataDir,
): Promise<void> {
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      if (writesBlocked) return;
      const idxPath = indexFilePath(dataDir);
      const tDir = threadsDirPath(dataDir);
      if (!idxPath || !tDir || !dataDir) {
        try {
          const compact: PersistedState = {
            activeSessionId: state.activeSessionId,
            settings: state.settings,
            // Browser storage is too small for documents and images
            composer: Object.fromEntries(
              Object.entries(state.composer).map(([id, { draft }]) => [id, { draft, ...NO_ATTACHMENTS }]),
            ),
            sessions: state.sessions.slice(0, 30).map((s) => ({
              ...s,
              messagesLoaded: true,
              messages: s.messages.slice(-60).map((m) => ({
                ...m,
                images: undefined,
              })),
            })),
          };
          await Storage.setItem(WEB_STATE_STORAGE_KEY, JSON.stringify(compact));
        } catch {
          storageProblemListener?.("save-failed");
        }
        return;
      }
      const unsaved = new Set<string>();
      let hasOtherFailure = false;
      // One thread that cannot be saved must not keep the others from it
      const saveThreadPart = async (title: string, save: () => Promise<void>) => {
        try {
          await save();
        } catch (err) {
          if ((err as { code?: string }).code === "ERR_OUT_OF_RANGE") unsaved.add(title);
          else hasOtherFailure = true;
        }
      };
      try {
        await fs.mkdir(tDir, { recursive: true, mode: 0o700 });
        const activeIds = new Set(state.sessions.map((s) => s.id));
        const detached: string[] = [];
        for (const { id, title } of state.sessions) {
          await saveThreadPart(title, async () => {
            detached.push(...(await saveAttachments(dataDir, id, state.composer[id] ?? NO_ATTACHMENTS)));
          });
        }
        // Before the index, which had them in earlier versions
        await saveDrafts(dataDir, state.composer);
        const index: PersistedIndex = {
          version: INDEX_VERSION,
          activeSessionId: state.activeSessionId,
          threads: state.sessions.map((s) => ({
            id: s.id,
            title: s.title,
            updatedAt: s.updatedAt,
            pinned: s.pinned,
            workspaceDir: s.workspaceDir,
            workCopy: s.workCopy,
            forkOriginCount: s.forkOriginCount,
            compactedThroughId: s.compactedThroughId,
            cliSessionIds: s.cliSessionIds,
            cliSyncedIds: s.cliSyncedIds,
            failed: hasFailed(s) || undefined,
            attached: attachedNames(state.composer[s.id]),
          })),
          ...(deletedThreads.size > 0 ? { deleted: [...deletedThreads] } : {}),
          settings: { ...unknownSettings, ...state.settings },
        };
        const indexJson = JSON.stringify(index, null, 2);
        if (indexJson !== lastSavedIndexJson) {
          await atomicWriteText(idxPath, indexJson);
          lastSavedIndexJson = indexJson;
        }
        await saveIndexBackup(idxPath, index);

        // Clean up caches for removed sessions
        for (const cachedId of savedThreads.keys()) {
          if (!activeIds.has(cachedId)) savedThreads.delete(cachedId);
        }

        for (const { id, title, messages, messagesLoaded } of state.sessions) {
          if (messagesLoaded === false) continue;
          const saved = savedThreads.get(id);
          if (saved?.messages === messages) continue;
          await saveThreadPart(title, async () => {
            const lines = (await externalizeMessageImages(messages, dataDir)).map(lineOf);
            const liveFile = liveCheckpointPath(tDir, id);
            const lastMsg = messages.at(-1);
            const lastLine = lines.at(-1) ?? "";
            const isStreamingSession = state.streamingSessionIds?.includes(id) === true;
            const partedCount = (saved?.parts ?? []).reduce((sum, p) => sum + p.lines, 0);
            // Fast sidecar path: while a single trailing assistant message is actively streaming,
            // write only that 1 JSON line to `<id>.live.json` instead of rewriting the whole `.jsonl` file every 3s.
            // Keep `saved.lines` strictly reflecting `.jsonl`/`.part` on disk so parted threads never lose data,
            // and flush into `.jsonl` as soon as streaming finishes or is stopped.
            const canUseSidecar =
              isStreamingSession &&
              Boolean(saved?.lines && saved.isWritten && lastMsg?.role === "assistant" && lastMsg.interrupted) &&
              lines.length > 0 &&
              partedCount < lines.length &&
              lastLine.length <= SAFE_CHARS &&
              (saved!.lines!.length === lines.length || saved!.lines!.length === lines.length - 1) &&
              lines.slice(0, -1).every((line, i) => line === saved!.lines![i]);
            if (canUseSidecar) {
              if (lastLine !== saved!.sidecarLine) {
                await atomicWriteText(liveFile, lastLine);
                savedThreads.set(id, { ...saved!, messages, sidecarLine: lastLine });
              } else {
                savedThreads.set(id, { ...saved!, messages });
              }
              return;
            }
            const isSame =
              saved?.sidecarLine === undefined &&
              saved?.lines?.length === lines.length &&
              lines.every((line, i) => line === saved.lines?.[i]);
            const note = tr(state.settings.locale ?? "en", "storage.earlierPartNote");
            const parts = isSame ? saved.parts : await writeStoredThread(tDir, safeThreadName(id), lines, saved, note);
            await fs.unlink(liveFile).catch(() => undefined);
            savedThreads.set(id, { messages, lines, parts, isWritten: true });
          });
        }
        // Most pictures leave the composer because they were sent; only look for the others on disk
        const isSent = (name: string) =>
          [...savedThreads.values()].some(
            ({ lines, sidecarLine }) =>
              lines?.some((line) => line.includes(name)) || Boolean(sidecarLine?.includes(name)),
          );
        await deleteUnusedAttachments(dataDir, detached.filter((name) => !isSent(name)));
      } catch {
        hasOtherFailure = true;
      }
      if (hasOtherFailure) storageProblemListener?.("save-failed");
      else if (unsaved.size > 0) storageProblemListener?.("thread-too-large", [...unsaved].join(", "));
    });
  return saveQueue;
}

/** The part of a message around the first match, or undefined. `query` is lower case. */
export interface MessageMatch {
  messageId: string;
  excerpt: string;
}

export function matchMessage(messages: ChatMessage[], query: string): MessageMatch | undefined {
  const texts = messages.flatMap((m) =>
    [...(m.supplements ?? []).map((s) => s.text), m.content].map((text) => ({ messageId: m.id, text })),
  );
  for (const { messageId, text } of texts) {
    const idx = text.toLowerCase().indexOf(query);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 36);
    const end = Math.min(text.length, idx + query.length + 72);
    const raw = text.slice(start, end).replace(/\s+/g, " ").trim();
    return { messageId, excerpt: `${start > 0 ? "…" : ""}${raw}${end < text.length ? "…" : ""}` };
  }
  return undefined;
}

/**
 * Searches the files of threads that are not in memory, newest first, and reports each match.
 * Stops when `isStale` says that the query changed.
 */
export async function searchThreadFiles(
  sessions: Session[],
  query: string,
  isStale: () => boolean,
  onMatch: (id: string, match: MessageMatch) => void,
  dataDir = process.dataDir,
): Promise<void> {
  const tDir = threadsDirPath(dataDir);
  const q = query.trim().toLowerCase();
  if (!tDir || !q) return;
  // Files hold JSON, so most can be ruled out without parsing them
  const escaped = JSON.stringify(q).slice(1, -1);
  for (const s of sessions) {
    if (s.messagesLoaded !== false) continue;
    const raw = await threadText(`${tDir}/${safeThreadFile(s.id)}`);
    if (isStale()) return;
    if (!raw.toLowerCase().includes(escaped)) continue;
    const match = matchMessage(parseThreadLines(raw).messages, q);
    if (match) onMatch(s.id, match);
  }
}
