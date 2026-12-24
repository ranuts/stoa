import * as fs from "fs/promises";
import process from "process";
import type { SpecMode } from "./engine";
import type { ContextMode } from "./fit";
import type { Locale } from "./i18n";
import type { ModelSpec } from "./models";
import type { ThemePreference } from "./theme";
import type { ChatMessage, CloudConfig, EngineBackend, RouteTarget, Session } from "./types";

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
}

interface PersistedIndex {
  version: 2;
  activeSessionId: string;
  threads: ThreadMeta[];
  settings: PersistedSettings;
}

function legacyStateFilePath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/stoa-state.json`;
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
  return `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.jsonl`;
}

function normalizeSettings(
  raw?: Partial<PersistedSettings> & { longContext32k?: boolean; draftSpecEnabled?: boolean },
): PersistedSettings {
  const legacyCtx: ContextMode = raw?.longContext32k ? "32k-q8" : "16k";
  const legacySpec: SpecMode = raw?.draftSpecEnabled ? "draft" : "ngram";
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
    enableThinking: Boolean(raw?.enableThinking),
    cachePrompt: raw?.cachePrompt ?? true,
    contextMode: raw?.contextMode ?? legacyCtx,
    cpuMoeOffload: Boolean(raw?.cpuMoeOffload),
    ecoMode: Boolean(raw?.ecoMode),
    idleUnloadMins: raw?.idleUnloadMins ?? 10,
    specMode: raw?.specMode ?? legacySpec,
    autoRoute: raw?.autoRoute ?? true,
    localRag: raw?.localRag ?? true,
    strictJson: Boolean(raw?.strictJson),
    toolsEnabled: Boolean(raw?.toolsEnabled),
  };
}

async function loadThreadMessages(dir: string, id: string): Promise<ChatMessage[]> {
  try {
    const raw = await fs.readFile(`${dir}/${safeThreadFile(id)}`, "utf8");
    const messages: ChatMessage[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        messages.push(JSON.parse(trimmed) as ChatMessage);
      } catch {
        // Skip corrupted line without breaking the rest of the thread
      }
    }
    return messages;
  } catch {
    return [];
  }
}

export async function loadPersistedState(): Promise<PersistedState | null> {
  const idxPath = indexFilePath();
  const tDir = threadsDirPath();
  if (idxPath && tDir) {
    try {
      const raw = await fs.readFile(idxPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedIndex>;
      if (Array.isArray(parsed.threads) && parsed.threads.length > 0 && parsed.settings) {
        const sessions: Session[] = [];
        for (const meta of parsed.threads) {
          const messages = await loadThreadMessages(tDir, meta.id);
          sessions.push({
            id: meta.id,
            title: meta.title,
            updatedAt: meta.updatedAt,
            pinned: meta.pinned,
            messages,
          });
        }
        return {
          sessions,
          activeSessionId: parsed.activeSessionId ?? sessions[0].id,
          settings: normalizeSettings(parsed.settings),
        };
      }
    } catch {
      // Fall through to legacy single-file migration
    }
  }

  const legacyPath = legacyStateFilePath();
  if (!legacyPath) return null;
  try {
    const raw = await fs.readFile(legacyPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedState> & {
      settings?: Partial<PersistedSettings> & {
        longContext32k?: boolean;
        draftSpecEnabled?: boolean;
      };
    };
    if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) return null;
    if (!parsed.settings) return null;
    const migrated: PersistedState = {
      sessions: parsed.sessions,
      activeSessionId: parsed.activeSessionId ?? parsed.sessions[0].id,
      settings: normalizeSettings(parsed.settings),
    };
    await savePersistedState(migrated);
    return migrated;
  } catch {
    return null;
  }
}

const lastSavedMessageHash = new Map<string, string>();

export async function savePersistedState(state: PersistedState): Promise<void> {
  const idxPath = indexFilePath();
  const tDir = threadsDirPath();
  if (!idxPath || !tDir || !process.dataDir) return;
  try {
    await fs.mkdir(tDir, { recursive: true });
    const index: PersistedIndex = {
      version: 2,
      activeSessionId: state.activeSessionId,
      threads: state.sessions.map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        pinned: s.pinned,
      })),
      settings: state.settings,
    };
    await fs.writeFile(idxPath, JSON.stringify(index, null, 2));

    for (const session of state.sessions) {
      const jsonl = session.messages.map((m) => JSON.stringify(m)).join("\n");
      const hash = `${session.messages.length}:${jsonl.length}:${jsonl.slice(-48)}`;
      if (lastSavedMessageHash.get(session.id) === hash) continue;
      await fs.writeFile(`${tDir}/${safeThreadFile(session.id)}`, jsonl);
      lastSavedMessageHash.set(session.id, hash);
    }
  } catch {
    // Ignore storage errors in sandboxed/headless environments
  }
}

/**
 * Full-text search across thread titles and message bodies.
 */
export function searchSessionsFullText(sessions: Session[], query: string): Session[] {
  const q = query.trim().toLowerCase();
  if (!q) return sessions;
  return sessions.filter((s) => {
    if (s.title.toLowerCase().includes(q)) return true;
    return s.messages.some((m) => m.content.toLowerCase().includes(q));
  });
}
