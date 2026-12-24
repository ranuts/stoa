import * as fs from "fs/promises";
import process from "process";
import type { Session } from "./types";

export interface PersistedSettings {
  baseUrl: string;
  activePresetId: string;
  enableThinking: boolean;
  cachePrompt: boolean;
  longContext32k: boolean;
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
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) return null;
    if (!parsed.settings) return null;
    return {
      sessions: parsed.sessions,
      activeSessionId: parsed.activeSessionId ?? parsed.sessions[0].id,
      settings: parsed.settings,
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
