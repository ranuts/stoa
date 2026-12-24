import * as fs from "fs/promises";
import process from "process";
import type { SpecMode } from "./engine";
import type { ContextMode } from "./fit";
import type { Locale } from "./i18n";
import type { ThemePreference } from "./theme";
import type { CloudConfig, EngineBackend, RouteTarget, Session } from "./types";

export interface PersistedSettings {
  locale?: Locale;
  themePref?: ThemePreference;
  baseUrl: string;
  routeTarget: RouteTarget;
  engineBackend: EngineBackend;
  cloud: Omit<CloudConfig, "apiKey">;
  mcpUrl: string;
  activePresetId: string;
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

function stateFilePath(): string | null {
  if (!process.dataDir) return null;
  return `${process.dataDir}/stoa-state.json`;
}

export async function loadPersistedState(): Promise<PersistedState | null> {
  const path = stateFilePath();
  if (!path) return null;
  try {
    const raw = await fs.readFile(path, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedState> & {
      settings?: Partial<PersistedSettings> & {
        longContext32k?: boolean;
        draftSpecEnabled?: boolean;
      };
    };
    if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) return null;
    if (!parsed.settings) return null;
    const legacyCtx: ContextMode = parsed.settings.longContext32k ? "32k-q8" : "16k";
    const legacySpec: SpecMode = parsed.settings.draftSpecEnabled ? "draft" : "ngram";
    return {
      sessions: parsed.sessions,
      activeSessionId: parsed.activeSessionId ?? parsed.sessions[0].id,
      settings: {
        locale: parsed.settings.locale,
        themePref: parsed.settings.themePref,
        baseUrl: parsed.settings.baseUrl ?? "http://127.0.0.1:8080",
        routeTarget: parsed.settings.routeTarget ?? "local",
        engineBackend: parsed.settings.engineBackend ?? "llama.cpp",
        cloud: {
          baseUrl: parsed.settings.cloud?.baseUrl ?? "https://api.openai.com",
          model: parsed.settings.cloud?.model ?? "gpt-4o-mini",
        },
        mcpUrl: parsed.settings.mcpUrl ?? "",
        activePresetId: parsed.settings.activePresetId ?? "fast-9b",
        enableThinking: Boolean(parsed.settings.enableThinking),
        cachePrompt: parsed.settings.cachePrompt ?? true,
        contextMode: parsed.settings.contextMode ?? legacyCtx,
        cpuMoeOffload: Boolean(parsed.settings.cpuMoeOffload),
        ecoMode: Boolean(parsed.settings.ecoMode),
        idleUnloadMins: parsed.settings.idleUnloadMins ?? 10,
        specMode: parsed.settings.specMode ?? legacySpec,
        autoRoute: parsed.settings.autoRoute ?? true,
        localRag: parsed.settings.localRag ?? true,
        strictJson: Boolean(parsed.settings.strictJson),
        toolsEnabled: Boolean(parsed.settings.toolsEnabled),
      },
    };
  } catch {
    return null;
  }
}

export async function savePersistedState(state: PersistedState): Promise<void> {
  const path = stateFilePath();
  if (!path || !process.dataDir) return;
  try {
    await fs.mkdir(process.dataDir, { recursive: true });
    await fs.writeFile(path, JSON.stringify(state, null, 2));
  } catch {
    // Ignore storage errors in sandboxed/headless environments
  }
}
