import * as fs from "fs/promises";
import { Storage } from "nsh";
import process from "process";
import type { CustomSkill } from "./commands";
import type { SpecMode } from "./engine";
import type { ContextMode } from "./fit";
import type { Locale } from "./i18n";
import type { ModelSpec } from "./models";
import type { ThemePreference } from "./theme";
import type { SearchApiProvider } from "./web";
import type {
  ChatMessage,
  CloudConfig,
  EngineBackend,
  MemoryItem,
  RouteTarget,
  ScheduledTask,
  Session,
} from "./types";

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
  backgroundMode?: boolean;
  webSearchEnabled?: boolean;
  chromeMcpAutoConnect?: boolean;
  searchApiProvider?: SearchApiProvider;
  permissionMode?: "ask" | "readonly" | "auto";
  midStreamBehavior?: "queue" | "steer";
  cloudProviderUrls?: Record<string, string>;
  cloudProviderModels?: Record<string, string[]>;
  providerFailoverOrder?: string[];
  temperature?: number;
  maxTokens?: number;
  customSkills?: CustomSkill[];
  memories?: MemoryItem[];
  scheduledTasks?: ScheduledTask[];
  enableThinking: boolean;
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

export interface PersistedState {
  sessions: Session[];
  activeSessionId: string;
  settings: PersistedSettings;
}

interface ThreadMeta {
  id: string;
  title: string;
  updatedAt?: number;
  pinned?: boolean;
  workspaceDir?: string;
  searchSnippet?: string;
}

interface PersistedIndex {
  version: 2;
  activeSessionId: string;
  threads: ThreadMeta[];
  settings: PersistedSettings;
}

function indexFilePath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/index.json`;
}

function threadsDirPath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/threads`;
}

function safeThreadFile(id: string): string {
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
  return `${out}.jsonl`;
}

function normalizeSettings(raw?: Partial<PersistedSettings>): PersistedSettings {
  return {
    locale: raw?.locale,
    themePref: raw?.themePref,
    baseUrl: raw?.baseUrl ?? "http://127.0.0.1:8080",
    routeTarget: raw?.routeTarget ?? "local",
    engineBackend: raw?.engineBackend ?? "llama.cpp",
    cloud: {
      baseUrl: raw?.cloud?.baseUrl ?? "https://api.openai.com",
      model: raw?.cloud?.model ?? "gpt-4o-mini",
    },
    mcpUrl: raw?.mcpUrl ?? "",
    activePresetId: raw?.activePresetId ?? "fast-9b",
    customSystemPrompt: raw?.customSystemPrompt ?? "",
    workspaceDir: raw?.workspaceDir ?? "",
    customModels: Array.isArray(raw?.customModels) ? raw.customModels : [],
    lastModelId: raw?.lastModelId ?? "",
    autoStartModel: raw?.autoStartModel ?? true,
    gatewayAutoStart: raw?.gatewayAutoStart ?? false,
    backgroundMode: raw?.backgroundMode ?? true,
    webSearchEnabled: raw?.webSearchEnabled ?? true,
    chromeMcpAutoConnect: raw?.chromeMcpAutoConnect ?? false,
    searchApiProvider: raw?.searchApiProvider ?? "none",
    permissionMode: raw?.permissionMode ?? "ask",
    midStreamBehavior: raw?.midStreamBehavior ?? "queue",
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

function attachmentsDirPath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/attachments`;
}

function safeAttachmentFile(id: string): string {
  return `${id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64)}.b64`;
}

async function externalizeMessageImages(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const aDir = attachmentsDirPath();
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
        const fileName = safeAttachmentFile(img.id);
        const fullPath = `${aDir}/${fileName}`;
        try {
          if (!dirEnsured) {
            await fs.mkdir(aDir, { recursive: true });
            dirEnsured = true;
          }
          if (!(await fs.exists(fullPath).catch(() => false))) {
            await fs.writeFile(fullPath, img.dataUrl);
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

async function hydrateMessageImages(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const aDir = attachmentsDirPath();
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

async function loadThreadMessages(dir: string, id: string): Promise<ChatMessage[]> {
  try {
    const raw = await fs.readFile(`${dir}/${safeThreadFile(id)}`, "utf8");
    const messages: ChatMessage[] = [];
    for (const line of raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        messages.push(JSON.parse(trimmed) as ChatMessage);
      } catch {
        // Skip corrupted line without breaking the rest of the thread
      }
    }
    return await hydrateMessageImages(messages);
  } catch {
    return [];
  }
}

const EAGER_THREAD_LOAD_LIMIT = 12;

export async function hydrateSessionMessages(id: string): Promise<ChatMessage[]> {
  const tDir = threadsDirPath();
  if (!tDir) return [];
  return loadThreadMessages(tDir, id);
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

export async function loadPersistedState(): Promise<PersistedState | null> {
  const idxPath = indexFilePath();
  const tDir = threadsDirPath();
  if (!idxPath || !tDir) {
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
        settings: normalizeSettings(parsed.settings),
      };
    } catch {
      return null;
    }
  }
  try {
    const raw = await fs.readFile(idxPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedIndex>;
    if (!Array.isArray(parsed.threads) || parsed.threads.length === 0 || !parsed.settings) {
      return null;
    }
    const activeId = parsed.activeSessionId ?? parsed.threads[0].id;
    const sessions = await Promise.all(
      parsed.threads.map(async (meta, i): Promise<Session> => {
        const shouldEagerLoad = meta.id === activeId || i < EAGER_THREAD_LOAD_LIMIT;
        const messages = shouldEagerLoad ? await loadThreadMessages(tDir, meta.id) : [];
        return {
          id: meta.id,
          title: meta.title,
          updatedAt: meta.updatedAt,
          pinned: meta.pinned,
          workspaceDir: meta.workspaceDir,
          messages,
          messagesLoaded: shouldEagerLoad,
          searchSnippet: meta.searchSnippet ?? (shouldEagerLoad ? buildSearchSnippet(messages) : ""),
        };
      }),
    );
    return {
      sessions,
      activeSessionId: activeId,
      settings: normalizeSettings(parsed.settings),
    };
  } catch {
    return null;
  }
}

const lastSavedMessageHash = new Map<string, string>();
const lastSavedMessagesRef = new Map<string, ChatMessage[]>();
const lastSavedMessagesMeta = new Map<string, { count: number; lastId: string }>();
let lastSavedIndexJson = "";
let saveQueue: Promise<void> = Promise.resolve();
let tmpWriteSeq = 0;

/**
 * Deletes the persisted JSONL file and hash cache entry for a removed session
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
      const tDir = threadsDirPath();
      if (!tDir) return;
      await fs.unlink(`${tDir}/${safeThreadFile(id)}`).catch(() => undefined);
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

export function savePersistedState(state: PersistedState): Promise<void> {
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      const idxPath = indexFilePath();
      const tDir = threadsDirPath();
      if (!idxPath || !tDir || !process.dataDir) {
        try {
          const compact: PersistedState = {
            activeSessionId: state.activeSessionId,
            settings: state.settings,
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
          // Ignore browser storage quota/private-mode errors
        }
        return;
      }
      try {
        await fs.mkdir(tDir, { recursive: true });
        const activeIds = new Set(state.sessions.map((s) => s.id));
        const index: PersistedIndex = {
          version: 2,
          activeSessionId: state.activeSessionId,
          threads: state.sessions.map((s) => ({
            id: s.id,
            title: s.title,
            updatedAt: s.updatedAt,
            pinned: s.pinned,
            workspaceDir: s.workspaceDir,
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
            const appended = await externalizeMessageImages(session.messages.slice(prevMeta!.count));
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

          const prepared = await externalizeMessageImages(session.messages);
          const jsonl = prepared.map((m) => JSON.stringify(m)).join("\n");
          const hash = `${session.updatedAt ?? 0}:${session.messages.length}:${jsonl.length}:${jsonl.slice(-48)}`;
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
        // Ignore storage errors in sandboxed/headless environments
      }
    });
  return saveQueue;
}

/**
 * Full-text search across thread titles, loaded message bodies, and lazy search snippets.
 */
export function searchSessionsFullText(sessions: Session[], query: string): Session[] {
  const q = query.trim().toLowerCase();
  if (!q) return sessions;
  return sessions.filter((s) => {
    if (s.title.toLowerCase().includes(q)) return true;
    if (s.searchSnippet && s.searchSnippet.toLowerCase().includes(q)) return true;
    return s.messages.some((m) => m.content.toLowerCase().includes(q));
  });
}
