import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, spawn } from "process";
import { checkServerHealth } from "./client";
import type { ContextMode } from "./fit";
import type { ModelSpec } from "./models";
import { detectPlatform, isDesktopPlatform } from "./platform";
import type { EngineBackend } from "./types";

export type SpecMode = "ngram" | "draft" | "mtp";

export interface LocalModelPaths {
  modelPath: string;
  mmprojPath?: string;
}

export interface EngineLaunchOptions {
  model: ModelSpec;
  backend: EngineBackend;
  port: number;
  contextMode: ContextMode;
  specMode: SpecMode;
  cpuMoeOffload: boolean;
  ecoMode?: boolean;
  slotSavePath?: string;
  onLog: (line: string) => void;
  onExit: (code: number | null) => void;
}

let activeChild: ChildProcess | null = null;
let activeModelId: string | null = null;

function safeHomedir(): string | null {
  try {
    return os.homedir();
  } catch {
    return process.env.HOME ?? null;
  }
}

async function findGgufInDir(dir: string, hint: string): Promise<LocalModelPaths | null> {
  try {
    const entries = await fs.readdir(dir);
    let modelPath: string | null = null;
    let mmprojPath: string | undefined;

    for (const name of entries) {
      if (!name.endsWith(".gguf")) continue;
      const lower = name.toLowerCase();
      if (lower.includes("mmproj")) {
        mmprojPath = `${dir}/${name}`;
      } else if (name === hint || lower.includes(hint.toLowerCase())) {
        modelPath = `${dir}/${name}`;
      }
    }
    if (modelPath) return { modelPath, mmprojPath };
  } catch {
    // Directory missing or unreadable
  }
  return null;
}

/**
 * Discovers whether a model is already cached locally (in app dataDir,
 * Hugging Face hub cache, or llama.cpp cache) so Stoa never re-downloads it.
 */
export async function findLocalModel(model: ModelSpec): Promise<LocalModelPaths | null> {
  const candidates: string[] = [];

  if (process.dataDir) {
    candidates.push(`${process.dataDir}/models`);
  }

  const home = safeHomedir();
  const platform = detectPlatform();
  if (home) {
    if (platform === "macos") {
      candidates.push(`${home}/Library/Application Support/Stoa/models`);
      candidates.push(`${home}/Library/Caches/llama.cpp`);
    } else if (platform === "windows") {
      const localAppData = process.env.LOCALAPPDATA;
      if (localAppData) {
        candidates.push(`${localAppData}/Stoa/models`);
        candidates.push(`${localAppData}/llama.cpp`);
      }
    } else if (platform === "linux") {
      candidates.push(`${home}/.local/share/stoa/models`);
      candidates.push(`${home}/.cache/llama.cpp`);
    }

    const hfDir = `${home}/.cache/huggingface/hub/models--${model.hfRepo.replace("/", "--")}/snapshots`;
    try {
      const snaps = await fs.readdir(hfDir);
      for (const snap of snaps) {
        candidates.push(`${hfDir}/${snap}`);
      }
    } catch {
      // No HF snapshot cached yet
    }
  }

  for (const dir of candidates) {
    const found = await findGgufInDir(dir, model.hfFileHint);
    if (found) return found;
  }
  return null;
}

export async function scanCachedModels(models: ModelSpec[]): Promise<Record<string, LocalModelPaths>> {
  const found: Record<string, LocalModelPaths> = {};
  for (const m of models) {
    const hit = await findLocalModel(m);
    if (hit) found[m.id] = hit;
  }
  return found;
}

async function resolveLlamaServerBinary(): Promise<string> {
  const platform = detectPlatform();
  if (platform === "windows") {
    return "llama-server.exe";
  }
  const hostCandidates =
    platform === "macos"
      ? ["/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server"]
      : ["/usr/local/bin/llama-server", "/usr/bin/llama-server"];
  for (const bin of hostCandidates) {
    try {
      if (await fs.exists(bin)) return bin;
    } catch {
      // ignore
    }
  }
  return "llama-server";
}

export function buildEngineArgs(
  opts: Pick<
    EngineLaunchOptions,
    "model" | "port" | "contextMode" | "specMode" | "cpuMoeOffload" | "ecoMode" | "slotSavePath"
  >,
  local: LocalModelPaths | null,
): string[] {
  const args: string[] = [];

  if (local) {
    args.push("-m", local.modelPath);
    if (local.mmprojPath) {
      args.push("--mmproj", local.mmprojPath);
    }
  } else {
    args.push("-hf", `${opts.model.hfRepo}:${opts.model.quant}`);
  }

  args.push(
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--jinja",
    "-fa",
    "on",
    "-ngl",
    "99",
  );

  if (opts.slotSavePath) {
    args.push("--slot-save-path", opts.slotSavePath);
  }

  if (opts.contextMode === "32k-q8") {
    args.push("-c", "32768", "-ctk", "q8_0", "-ctv", "q8_0");
  } else if (opts.contextMode === "32k-q8q4") {
    args.push("-c", "32768", "-ctk", "q8_0", "-ctv", "q4_0");
  } else if (opts.contextMode === "64k-q4") {
    args.push("-c", "65536", "-ctk", "q4_0", "-ctv", "q4_0");
  } else {
    args.push("-c", "16384");
  }

  if (opts.ecoMode) {
    args.push("-b", "512", "-ub", "256");
  }

  if (opts.model.isMoe && opts.cpuMoeOffload) {
    args.push("--cpu-moe");
  }

  if (opts.specMode === "mtp") {
    args.push(
      "--spec-type",
      "draft-mtp,ngram-simple",
      "--spec-ngram-simple-size-n",
      "6",
      "--spec-ngram-simple-size-m",
      "32",
    );
  } else if (opts.specMode === "draft" && opts.model.draftHfRepo) {
    args.push(
      "--spec-type",
      "draft-simple,ngram-simple",
      "--spec-draft-hf",
      opts.model.draftHfRepo,
      "--spec-ngram-simple-size-n",
      "6",
      "--spec-ngram-simple-size-m",
      "32",
    );
  } else {
    args.push(
      "--spec-type",
      "ngram-simple",
      "--spec-ngram-simple-size-n",
      "6",
      "--spec-ngram-simple-size-m",
      "32",
    );
  }

  return args;
}

export function stopManagedEngine(): void {
  if (activeChild) {
    try {
      activeChild.kill();
    } catch {
      // ignore already exited
    }
    activeChild = null;
  }
  activeModelId = null;
}

export function getManagedModelId(): string | null {
  return activeModelId;
}

export async function startManagedEngine(opts: EngineLaunchOptions): Promise<void> {
  if (!isDesktopPlatform()) {
    throw new Error("Local engine spawning is available on macOS, Windows, and Linux desktops. On mobile, connect to your LAN server or switch to Cloud.");
  }
  stopManagedEngine();

  let child: ChildProcess;

  if (opts.backend === "mlx" && detectPlatform() === "macos") {
    opts.onLog(`Starting Apple MLX server for ${opts.model.name}…`);
    const mlxArgs = [
      "--model",
      opts.model.hfRepo,
      "--host",
      "127.0.0.1",
      "--port",
      String(opts.port),
    ];
    child = spawn("mlx_lm.server", mlxArgs, { lines: true });
  } else {
    let slotDir = opts.slotSavePath;
    if (!slotDir && process.dataDir) {
      slotDir = `${process.dataDir}/kv-slots`;
    }
    if (slotDir) {
      try {
        await fs.mkdir(slotDir, { recursive: true });
      } catch {
        slotDir = undefined;
      }
    }

    const local = await findLocalModel(opts.model);
    if (local) {
      opts.onLog(`Using cached ${opts.model.name} (${opts.model.quant})`);
    } else {
      opts.onLog(`Downloading ${opts.model.hfRepo}:${opts.model.quant}…`);
    }

    const args = buildEngineArgs({ ...opts, slotSavePath: slotDir }, local);
    const assetBin =
      detectPlatform() === "windows" ? "asset:/bin/llama-server.exe" : "asset:/bin/llama-server";

    // Prefer bundled asset binary when packaged, fall back to installed binary.
    try {
      child = spawn(assetBin, args, { lines: true });
    } catch {
      const bin = await resolveLlamaServerBinary();
      child = spawn(bin, args, { lines: true });
    }
  }

  activeChild = child;
  activeModelId = opts.model.id;

  let exited = false;
  child.on("stderr", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (
      trimmed.includes("%") ||
      trimmed.includes("loading") ||
      trimmed.includes("listening") ||
      trimmed.includes("error") ||
      trimmed.includes("download")
    ) {
      opts.onLog(trimmed.slice(0, 96));
    }
  });
  child.on("exit", (res) => {
    exited = true;
    if (activeChild === child) {
      activeChild = null;
      activeModelId = null;
    }
    opts.onExit(res.code ?? null);
  });

  // Poll /health until ready (up to 10 minutes to accommodate initial model download).
  const baseUrl = `http://127.0.0.1:${opts.port}`;
  for (let i = 0; i < 600; i++) {
    if (exited || activeChild !== child) {
      throw new Error("llama-server exited before becoming ready");
    }
    const status = await checkServerHealth(baseUrl);
    if (status.state === "online") {
      opts.onLog(`Ready: ${opts.model.name} on :${opts.port}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  throw new Error("Timed out waiting for llama-server /health");
}
