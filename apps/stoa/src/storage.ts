import * as fs from "fs/promises";
import { Storage } from "nsh";
import process from "process";
import { DEFAULT_CLOUD } from "./inference/cloud-presets";
import type { CustomSkill } from "./commands";
import type { SpecMode } from "./inference/engine";
import type { ContextMode } from "./inference/fit";
import { deleteThreadBackups } from "./harness/hitl";
import type { Locale } from "./i18n";
import type { ModelSpec } from "./inference/models";
import type { AttachedDocument } from "./harness/rag";
import type { TaskRecord } from "./schedule";
import type { ThemePreference } from "./theme";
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
  mcpUrl: string;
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
  searchApiProvider?: SearchApiProvider;
  permissionMode?: "ask" | "readonly" | "auto";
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
  settings: PersistedSettings;
}

interface ThreadMeta {
  id: string;
  title: string;
  updatedAt?: number;
  pinned?: boolean;
  workspaceDir?: string;
  searchSnippet?: string;
  forkOriginCount?: number;
  compactedThroughId?: string;
  cliSessionIds?: Session["cliSessionIds"];
  cliSyncedIds?: Session["cliSyncedIds"];
  failed?: boolean;
  draft?: string;
  /** Names of what is in the thread's attachment file, to know when that file is lost. */
  attached?: string[];
}

interface PersistedIndex {
  version: 2;
  activeSessionId: string;
  threads: ThreadMeta[];
  settings: PersistedSettings;
}

export type StorageProblem = "save-failed" | "read-failed" | "index-recovered";

let storageProblemListener: ((problem: StorageProblem) => void) | null = null;
// Set when existing data could not be read: saving would replace it with defaults.
let writesBlocked = false;

/** Registers the UI callback told about storage failures that would otherwise be silent. */
export function onStorageProblem(listener: ((problem: StorageProblem) => void) | null): void {
  storageProblemListener = listener;
}

function indexFilePath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/index.json` : null;
}

function threadsDirPath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/threads` : null;
}

function safeThreadName(id: string): string {
  let out = "";
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    const ok =
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      c === 95 ||
      c === 45;
    out += ok ? id[i] : "_";
  }
  return out;
}

const safeThreadFile = (id: string) => `${safeThreadName(id)}.jsonl`;

/** The documents and images attached in the composer of a thread. */
const composerFile = (dataDir: string, id: string) => `${dataDir}/composer/${safeThreadName(id)}.json`;

function attachedNames(input: ComposerInput | undefined): string[] | undefined {
  const names = [...(input?.docs ?? []), ...(input?.images ?? [])].map((a) => a.name);
  return names.length > 0 ? names : undefined;
}

function normalizeSettings(raw?: Partial<PersistedSettings>): PersistedSettings {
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
    mcpUrl: raw?.mcpUrl ?? "",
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
    searchApiProvider: raw?.searchApiProvider ?? "none",
    permissionMode: raw?.permissionMode ?? "ask",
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

const ATTACHMENT_PREFIX = "attachment://";
const EXTERNALIZE_IMAGE_THRESHOLD = 8192;

function attachmentsDirPath(dataDir = process.dataDir): string | null {
  if (!dataDir) return null;
  return `${dataDir}/attachments`;
}

function shortContentHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

function safeAttachmentFile(id: string, dataUrl?: string): string {
  const base = id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 44);
  const suffix = dataUrl ? `-${shortContentHash(dataUrl)}` : "";
  return `${base}${suffix}.b64`;
}

async function externalizeMessageImages(
  messages: ChatMessage[],
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const aDir = attachmentsDirPath(dataDir);
  if (!aDir) return messages;
  let dirEnsured = false;
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (!m.images || m.images.length === 0) {
      out.push(m);
      continue;
    }
    let changed = false;
    const nextImgs = [];
    for (const img of m.images) {
      if (
        img.dataUrl.startsWith("data:") &&
        img.dataUrl.length > EXTERNALIZE_IMAGE_THRESHOLD
      ) {
        const fileName = safeAttachmentFile(img.id, img.dataUrl);
        const fullPath = `${aDir}/${fileName}`;
        try {
          if (!dirEnsured) {
            await fs.mkdir(aDir, { recursive: true });
            dirEnsured = true;
          }
          if (!(await fs.exists(fullPath).catch(() => false))) {
            const tmpPath = `${fullPath}.${Date.now().toString(36)}.tmp`;
            await fs.writeFile(tmpPath, img.dataUrl);
            await fs.rename(tmpPath, fullPath).catch(async () => {
              await fs.unlink(tmpPath).catch(() => undefined);
              if (!(await fs.exists(fullPath).catch(() => false))) {
                await fs.writeFile(fullPath, img.dataUrl);
              }
            });
          }
          nextImgs.push({ ...img, dataUrl: `${ATTACHMENT_PREFIX}${fileName}` });
          changed = true;
          continue;
        } catch {
          // fallback to inline dataUrl
        }
      }
      nextImgs.push(img);
    }
    out.push(changed ? { ...m, images: nextImgs } : m);
  }
  return out;
}

async function hydrateMessageImages(
  messages: ChatMessage[],
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const aDir = attachmentsDirPath(dataDir);
  if (!aDir) return messages;
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (!m.images || !m.images.some((i) => i.dataUrl.startsWith(ATTACHMENT_PREFIX))) {
      out.push(m);
      continue;
    }
    const nextImgs = await Promise.all(
      m.images.map(async (img) => {
        if (!img.dataUrl.startsWith(ATTACHMENT_PREFIX)) return img;
        const fileName = img.dataUrl.slice(ATTACHMENT_PREFIX.length);
        if (!fileName || fileName.includes("/") || fileName.includes("..")) return img;
        try {
          const restored = await fs.readFile(`${aDir}/${fileName}`, "utf8");
          return restored ? { ...img, dataUrl: restored } : img;
        } catch {
          return img;
        }
      }),
    );
    out.push({ ...m, images: nextImgs });
  }
  return out;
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

/** Reads one thread. A missing file is an empty thread; an unreadable one throws. */
async function loadThreadMessages(
  dir: string,
  id: string,
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const file = `${dir}/${safeThreadFile(id)}`;
  if (!(await fs.exists(file))) return [];
  const raw = await fs.readFile(file, "utf8");
  const { messages, corrupted } = parseThreadLines(raw);
  // The next save drops unparsable lines, so keep the original next to it.
  if (corrupted) await fs.writeFile(`${file}.corrupt-${Date.now().toString(36)}`, raw);
  return hydrateMessageImages(messages, dataDir);
}

const EAGER_THREAD_LOAD_LIMIT = 12;

export async function hydrateSessionMessages(
  id: string,
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const tDir = threadsDirPath(dataDir);
  if (!tDir) return [];
  return loadThreadMessages(tDir, id, dataDir);
}

/** Returns `sessions` with every lazily loaded thread read from disk. Rejects if one is unreadable. */
export async function withLoadedMessages(sessions: Session[]): Promise<Session[]> {
  const out: Session[] = [];
  for (const s of sessions) {
    out.push(
      s.messagesLoaded === false
        ? { ...s, messages: await hydrateSessionMessages(s.id), messagesLoaded: true }
        : s,
    );
  }
  return out;
}

function buildSearchSnippet(messages: ChatMessage[]): string {
  if (messages.length === 0) return "";
  return messages
    .slice(-8)
    .map((m) => m.content.slice(0, 140))
    .join(" ")
    .replace(/\s+/g, " ")
    .slice(0, 600);
}

const WEB_STATE_STORAGE_KEY = "stoa.web.state.v2";

/** Finds non-empty thread files the index no longer lists. */
async function recoverOrphanThreads(tDir: string, knownFiles: Set<string>): Promise<Session[]> {
  const names = await fs.readdir(tDir).catch(() => [] as string[]);
  const out: Session[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl") || knownFiles.has(name)) continue;
    try {
      const file = `${tDir}/${name}`;
      const { messages } = parseThreadLines(await fs.readFile(file, "utf8"));
      if (messages.length === 0) continue;
      const stat = await fs.stat(file);
      const firstUser = messages.find((m) => m.role === "user" && m.content.trim());
      out.push({
        id: name.slice(0, -".jsonl".length),
        title: firstUser?.content.trim().slice(0, 32) ?? "",
        updatedAt: Number(stat.mtimeMs) || Date.now(),
        messages: [],
        messagesLoaded: false,
        searchSnippet: buildSearchSnippet(messages),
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

export async function loadPersistedState(
  dataDir = process.dataDir,
): Promise<PersistedState | null> {
  writesBlocked = false;
  lastSavedIndexJson = "";
  lastSavedMessageHash.clear();
  lastSavedMessagesRef.clear();
  lastSavedMessagesMeta.clear();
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
    if (await fs.exists(idxPath)) {
      hasIndexFile = true;
      const raw = await fs.readFile(idxPath, "utf8");
      try {
        const value = JSON.parse(raw) as Partial<PersistedIndex> | null;
        if (!value || typeof value !== "object") throw new Error("Invalid index");
        parsed = value;
      } catch {
        hasIndexFile = false;
        if (!(await setAsideCorruptIndex(idxPath, raw))) {
          writesBlocked = true;
          storageProblemListener?.("read-failed");
          return null;
        }
        storageProblemListener?.("index-recovered");
      }
    }
    const threads = Array.isArray(parsed.threads) ? parsed.threads : [];
    const recovered = await recoverOrphanThreads(
      tDir,
      new Set(threads.map((t) => safeThreadFile(t.id))),
    );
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
    const composer: Record<string, ComposerInput> = {};
    const lostAttachments: Record<string, string[]> = {};
    const sessions = await Promise.all(
      threads.map(async ({ draft = "", attached = [], ...meta }, i): Promise<Session> => {
        const files = attached.length > 0 ? await loadAttachments(dataDir, meta.id) : NO_ATTACHMENTS;
        if (!files) lostAttachments[meta.id] = attached;
        if (draft || files?.docs.length || files?.images.length) {
          composer[meta.id] = { draft, ...(files ?? NO_ATTACHMENTS) };
        }
        const shouldEagerLoad = meta.id === activeId || i < EAGER_THREAD_LOAD_LIMIT;
        let messages: ChatMessage[] = [];
        if (shouldEagerLoad) {
          try {
            messages = await loadThreadMessages(tDir, meta.id, dataDir);
          } catch {
            unreadable = true;
            return { ...meta, messages: [], messagesLoaded: false, loadError: true };
          }
        }
        return {
          ...meta,
          messages,
          messagesLoaded: shouldEagerLoad,
          searchSnippet: meta.searchSnippet ?? (shouldEagerLoad ? buildSearchSnippet(messages) : ""),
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
const lastSavedAttachments = new Map<string, Attachments>();

/** Reads what was attached in a thread; null when that is no longer possible. */
async function loadAttachments(dataDir: string, id: string): Promise<Attachments | null> {
  try {
    const raw = await fs.readFile(composerFile(dataDir, id), "utf8");
    const { docs, images } = JSON.parse(raw) as Attachments;
    if (!Array.isArray(docs) || !Array.isArray(images)) return null;
    lastSavedAttachments.set(id, { docs, images });
    return { docs, images };
  } catch {
    return null;
  }
}

/** Drafts change with every key, so they live in the index and this large part only follows changes. */
async function saveAttachments(dataDir: string, id: string, input: Attachments): Promise<void> {
  const last = lastSavedAttachments.get(id) ?? NO_ATTACHMENTS;
  const { docs, images } = input;
  const file = composerFile(dataDir, id);
  if (docs.length === 0 && images.length === 0) {
    if (last.docs.length > 0 || last.images.length > 0) await fs.unlink(file).catch(() => undefined);
  } else if (last.docs !== docs || last.images !== images) {
    await fs.mkdir(`${dataDir}/composer`, { recursive: true });
    await atomicWriteText(file, JSON.stringify({ docs, images }));
  }
  lastSavedAttachments.set(id, { docs, images });
}

const lastSavedMessageHash = new Map<string, string>();
const lastSavedMessagesRef = new Map<string, ChatMessage[]>();
const lastSavedMessagesMeta = new Map<string, { count: number; lastId: string }>();
let lastSavedIndexJson = "";
let saveQueue: Promise<void> = Promise.resolve();
let tmpWriteSeq = 0;

/** For each tool call that a saved thread still contains, the name of that thread. */
async function threadsShowing(tDir: string, toolCallIds: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const name of await fs.readdir(tDir).catch(() => [] as string[])) {
    if (found.size === toolCallIds.length) break;
    if (!name.endsWith(".jsonl")) continue;
    const raw = await fs.readFile(`${tDir}/${name}`, "utf8").catch(() => "");
    for (const id of toolCallIds) if (raw.includes(`"${id}"`)) found.set(id, name.slice(0, -".jsonl".length));
  }
  return found;
}

/**
 * Deletes everything kept for a removed session (messages, attachments, undo backups)
 * so deleted conversations never linger on disk. Serialized on `saveQueue` to
 * prevent an in-flight save from recreating a deleted thread file.
 */
export function deletePersistedThread(id: string): Promise<void> {
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      lastSavedMessageHash.delete(id);
      lastSavedMessagesRef.delete(id);
      lastSavedMessagesMeta.delete(id);
      lastSavedAttachments.delete(id);
      const tDir = threadsDirPath();
      if (!tDir || !process.dataDir) return;
      await fs.unlink(`${tDir}/${safeThreadFile(id)}`).catch(() => undefined);
      await fs.unlink(composerFile(process.dataDir, id)).catch(() => undefined);
      await deleteThreadBackups(id, (toolCallIds) => threadsShowing(tDir, toolCallIds));
    });
  return saveQueue;
}

async function atomicWriteText(targetPath: string, content: string): Promise<void> {
  const tmpPath = `${targetPath}.tmp-${Date.now().toString(36)}-${(++tmpWriteSeq).toString(36)}`;
  try {
    await fs.writeFile(tmpPath, content);
    try {
      await fs.rename(tmpPath, targetPath);
    } catch {
      // Windows AV/FS lock fallback: direct overwrite then clean tmp
      await fs.writeFile(targetPath, content);
      await fs.unlink(tmpPath).catch(() => undefined);
    }
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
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
      try {
        await fs.mkdir(tDir, { recursive: true });
        const activeIds = new Set(state.sessions.map((s) => s.id));
        for (const { id } of state.sessions) {
          await saveAttachments(dataDir, id, state.composer[id] ?? NO_ATTACHMENTS);
        }
        const index: PersistedIndex = {
          version: 2,
          activeSessionId: state.activeSessionId,
          threads: state.sessions.map((s) => ({
            id: s.id,
            title: s.title,
            updatedAt: s.updatedAt,
            pinned: s.pinned,
            workspaceDir: s.workspaceDir,
            forkOriginCount: s.forkOriginCount,
            compactedThroughId: s.compactedThroughId,
            cliSessionIds: s.cliSessionIds,
            cliSyncedIds: s.cliSyncedIds,
            failed: hasFailed(s) || undefined,
            draft: state.composer[s.id]?.draft || undefined,
            attached: attachedNames(state.composer[s.id]),
            searchSnippet:
              s.messagesLoaded === false
                ? s.searchSnippet
                : buildSearchSnippet(s.messages) || s.searchSnippet,
          })),
          settings: state.settings,
        };
        const indexJson = JSON.stringify(index, null, 2);
        if (indexJson !== lastSavedIndexJson) {
          await atomicWriteText(idxPath, indexJson);
          lastSavedIndexJson = indexJson;
        }

        // Clean up caches for removed sessions
        for (const cachedId of lastSavedMessageHash.keys()) {
          if (!activeIds.has(cachedId)) {
            lastSavedMessageHash.delete(cachedId);
            lastSavedMessagesRef.delete(cachedId);
            lastSavedMessagesMeta.delete(cachedId);
          }
        }

        for (const session of state.sessions) {
          if (session.messagesLoaded === false) continue;
          if (lastSavedMessagesRef.get(session.id) === session.messages) continue;
          const prevRef = lastSavedMessagesRef.get(session.id);
          const prevMeta = lastSavedMessagesMeta.get(session.id);
          const threadPath = `${tDir}/${safeThreadFile(session.id)}`;

          // Append-only fast path: when only new messages were appended after a previously saved prefix
          const canAppendOnly =
            Boolean(prevRef && prevMeta && prevMeta.count > 0 && session.messages.length > prevMeta.count) &&
            prevRef!.every((m, idx) => session.messages[idx] === m) &&
            session.messages[prevMeta!.count - 1]?.id === prevMeta!.lastId;

          if (canAppendOnly) {
            const appended = await externalizeMessageImages(
              session.messages.slice(prevMeta!.count),
              dataDir,
            );
            const appendChunk = `\n${appended.map((m) => JSON.stringify(m)).join("\n")}`;
            try {
              const existing = await fs.readFile(threadPath, "utf8");
              await atomicWriteText(threadPath, `${existing}${appendChunk}`);
              const lastMsg = session.messages[session.messages.length - 1];
              lastSavedMessagesRef.set(session.id, session.messages);
              lastSavedMessagesMeta.set(session.id, {
                count: session.messages.length,
                lastId: lastMsg?.id ?? "",
              });
              lastSavedMessageHash.set(
                session.id,
                `${session.updatedAt ?? 0}:${session.messages.length}:append:${lastMsg?.id ?? ""}`,
              );
              continue;
            } catch {
              // Fall through to full atomic rewrite if file missing or append failed
            }
          }

          const prepared = await externalizeMessageImages(session.messages, dataDir);
          const jsonl = prepared.map((m) => JSON.stringify(m)).join("\n");
          let fnv = 0x811c9dc5;
          for (let ci = 0; ci < jsonl.length; ci++) {
            fnv ^= jsonl.charCodeAt(ci);
            fnv = Math.imul(fnv, 0x01000193);
          }
          const hash = `${session.updatedAt ?? 0}:${session.messages.length}:${jsonl.length}:${(fnv >>> 0).toString(16)}`;
          if (lastSavedMessageHash.get(session.id) === hash) {
            lastSavedMessagesRef.set(session.id, session.messages);
            continue;
          }
          await atomicWriteText(threadPath, jsonl);
          lastSavedMessageHash.set(session.id, hash);
          lastSavedMessagesRef.set(session.id, session.messages);
          lastSavedMessagesMeta.set(session.id, {
            count: session.messages.length,
            lastId: session.messages[session.messages.length - 1]?.id ?? "",
          });
        }
      } catch {
        storageProblemListener?.("save-failed");
      }
    });
  return saveQueue;
}

/** The part of a message around the first match, or undefined. `query` is lower case. */
export function matchExcerpt(messages: ChatMessage[], query: string): string | undefined {
  const texts = messages.flatMap((m) => [...(m.supplements ?? []).map((s) => s.text), m.content]);
  for (const text of texts) {
    const idx = text.toLowerCase().indexOf(query);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 36);
    const end = Math.min(text.length, idx + query.length + 72);
    const raw = text.slice(start, end).replace(/\s+/g, " ").trim();
    return `${start > 0 ? "…" : ""}${raw}${end < text.length ? "…" : ""}`;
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
  onMatch: (id: string, excerpt: string) => void,
  dataDir = process.dataDir,
): Promise<void> {
  const tDir = threadsDirPath(dataDir);
  const q = query.trim().toLowerCase();
  if (!tDir || !q) return;
  // Files hold JSON, so most can be ruled out without parsing them
  const escaped = JSON.stringify(q).slice(1, -1);
  for (const s of sessions) {
    if (s.messagesLoaded !== false) continue;
    const raw = await fs.readFile(`${tDir}/${safeThreadFile(s.id)}`, "utf8").catch(() => "");
    if (isStale()) return;
    if (!raw.toLowerCase().includes(escaped)) continue;
    const excerpt = matchExcerpt(parseThreadLines(raw).messages, q);
    if (excerpt) onMatch(s.id, excerpt);
  }
}
