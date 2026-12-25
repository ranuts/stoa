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
let activeDownloadChild: ChildProcess | null = null;

export interface DownloadProgress {
  modelId: string;
  percent: number;
  detail: string;
}

export function cancelActiveDownload(): boolean {
  if (!activeDownloadChild) return false;
  try {
    activeDownloadChild.kill();
  } catch {
    // ignore
  }
  activeDownloadChild = null;
  return true;
}

/**
 * Queries real resident memory (RSS in MB) of the running llama-server process
 * on macOS, Linux, and Windows so users can observe actual RAM impact live.
 */
export async function getEngineRssMb(): Promise<number | null> {
  if (!activeChild || !isDesktopPlatform()) return null;
  const pid = (activeChild as unknown as { pid?: number }).pid;
  if (!pid) return null;
  const plat = detectPlatform();
  try {
    if (plat === "windows") {
      const out = await new Promise<string>((resolve) => {
        let buf = "";
        const ps = spawn(
          "powershell.exe",
          ["-NoProfile", "-Command", `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64`],
          { lines: true },
        );
        ps.on("stdout", (line) => {
          buf += line;
        });
        ps.on("exit", () => resolve(buf));
      });
      const bytes = parseInt(out.trim(), 10);
      if (!Number.isFinite(bytes) || bytes <= 0) return null;
      return Math.round(bytes / (1024 * 1024));
    }
    const out = await new Promise<string>((resolve) => {
      let buf = "";
      const ps = spawn("/bin/ps", ["-o", "rss=", "-p", String(pid)], { lines: true });
      ps.on("stdout", (line) => {
        buf += line;
      });
      ps.on("exit", () => resolve(buf));
    });
    const kb = parseInt(out.trim(), 10);
    if (!Number.isFinite(kb) || kb <= 0) return null;
    return Math.round(kb / 1024);
  } catch {
    return null;
  }
}

function safeHomedir(): string | null {
  try {
    return os.homedir();
  } catch {
    return process.env.HOME ?? null;
  }
}

export interface DiscoveredGguf {
  name: string;
  path: string;
  source: "Stoa" | "LM Studio" | "HuggingFace" | "Ollama" | "llama.cpp";
}

async function walkGgufFiles(dir: string, maxDepth = 3): Promise<string[]> {
  if (maxDepth < 0) return [];
  const results: string[] = [];
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const subdirs: string[] = [];
    for (const entry of entries) {
      const name = typeof entry === "string" ? entry : entry.name;
      const full = `${dir}/${name}`;
      if (name.endsWith(".gguf")) {
        results.push(full);
      } else if (maxDepth > 0 && !name.startsWith(".")) {
        const isDir = typeof entry === "string" ? true : entry.isDirectory();
        if (isDir) subdirs.push(full);
      }
    }
    if (subdirs.length > 0) {
      const nestedLists = await Promise.all(subdirs.map((sub) => walkGgufFiles(sub, maxDepth - 1)));
      for (const nested of nestedLists) {
        for (const n of nested) results.push(n);
      }
    }
  } catch {
    // Directory missing or unreadable
  }
  return results;
}

/**
 * Scans Stoa, LM Studio, HuggingFace, Ollama, and llama.cpp caches so existing
 * multi-GB GGUF weights on disk are reused without re-downloading.
 */
export async function discoverExternalGgufs(): Promise<DiscoveredGguf[]> {
  const home = safeHomedir();
  if (!home) return [];

  const roots: Array<{ dir: string; source: DiscoveredGguf["source"] }> = [
    { dir: `${home}/Library/Application Support/Stoa/models`, source: "Stoa" },
    { dir: `${home}/.lmstudio/models`, source: "LM Studio" },
    { dir: `${home}/.cache/lm-studio/models`, source: "LM Studio" },
    { dir: `${home}/.cache/huggingface/hub`, source: "HuggingFace" },
    { dir: `${home}/Library/Caches/llama.cpp`, source: "llama.cpp" },
    { dir: `${home}/.cache/llama.cpp`, source: "llama.cpp" },
    { dir: `${home}/.ollama/models`, source: "Ollama" },
  ];
  if (process.dataDir) {
    roots.unshift({ dir: `${process.dataDir}/models`, source: "Stoa" });
  }

  const perRoot = await Promise.all(
    roots.map(async (root) => ({
      source: root.source,
      files: await walkGgufFiles(root.dir, 3),
    })),
  );
  const seen = new Set<string>();
  const out: DiscoveredGguf[] = [];
  for (const { source, files } of perRoot) {
    for (const full of files) {
      const base = full.split("/").pop() ?? full;
      if (base.toLowerCase().includes("mmproj") || seen.has(full)) continue;
      seen.add(full);
      out.push({ name: base, path: full, source });
    }
  }
  return out;
}

export function buildResumableDownloadArgs(
  model: ModelSpec,
  destPath: string,
): { url: string; args: string[] } {
  const url = `https://huggingface.co/${model.hfRepo}/resolve/main/${model.hfFileHint}`;
  return {
    url,
    args: ["-fSL", "-C", "-", "--progress-bar", "-o", destPath, url],
  };
}

/**
 * Downloads a model GGUF into Stoa's local model directory with HTTP Range
 * resume (`curl -C -`) so interrupted multi-GB transfers never start over.
 */
export async function downloadModelResumable(
  model: ModelSpec,
  onProgress: (line: string, progress?: DownloadProgress) => void,
): Promise<string> {
  if (!isDesktopPlatform()) {
    throw new Error("Resumable GGUF download is only available on desktop.");
  }
  cancelActiveDownload();
  const home = safeHomedir();
  const dir = process.dataDir
    ? `${process.dataDir}/models`
    : `${home ?? "."}/Library/Application Support/Stoa/models`;
  await fs.mkdir(dir, { recursive: true });
  const destPath = `${dir}/${model.hfFileHint}`;
  const partPath = `${destPath}.part`;
  const { args } = buildResumableDownloadArgs(model, partPath);

  onProgress(`Downloading ${model.name} (resumable)…`, {
    modelId: model.id,
    percent: 0,
    detail: "Connecting…",
  });
  return await new Promise<string>((resolve, reject) => {
    const child = spawn("curl", args, { lines: true });
    activeDownloadChild = child;
    child.on("stderr", (line) => {
      const t = line.trim();
      if (!t) return;
      const pctMatch = t.match(/(\d+(?:\.\d+)?)%/);
      const percent = pctMatch ? Math.min(100, Math.round(parseFloat(pctMatch[1]))) : undefined;
      onProgress(
        t.slice(0, 64),
        percent !== undefined
          ? { modelId: model.id, percent, detail: `${percent}%` }
          : undefined,
      );
    });
    child.on("exit", (res) => {
      if (activeDownloadChild === child) activeDownloadChild = null;
      if (res.code === 0) {
        void fs
          .rename(partPath, destPath)
          .then(() => {
            onProgress(`Downloaded ${model.name}`, {
              modelId: model.id,
              percent: 100,
              detail: "Done",
            });
            resolve(destPath);
          })
          .catch((err) => reject(err));
      } else {
        reject(new Error(res.code === null ? "Download cancelled" : `curl exited with code ${res.code}`));
      }
    });
  });
}

function normalizeModelToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Matches a GGUF filename against a ModelSpec without cross-model false positives
 * (e.g. a shared `Q4_K_M.gguf` suffix must NEVER match a different model family).
 */
export function matchesModelFilename(
  fileName: string,
  model: ModelSpec,
  insideOwnHfRepo = false,
): boolean {
  const lower = fileName.toLowerCase();
  if (!lower.endsWith(".gguf") || lower.includes("mmproj")) return false;
  const hintLower = model.hfFileHint.toLowerCase();
  if (lower === hintLower) return true;
  if (insideOwnHfRepo) {
    return lower.includes(model.quant.toLowerCase()) || lower.includes(hintLower);
  }
  // In shared directories, require BOTH model identity (normalized name/id) and quant
  const normFile = normalizeModelToken(fileName);
  const normId = normalizeModelToken(model.id.replace(/-moe$/, ""));
  const normName = normalizeModelToken(model.name.replace(/-qat$/i, ""));
  const quantLower = model.quant.toLowerCase();
  const hasModelIdentity =
    (normId.length >= 6 && normFile.includes(normId)) ||
    (normName.length >= 6 && normFile.includes(normName));
  return hasModelIdentity && (quantLower === "gguf" || lower.includes(quantLower));
}

async function findGgufInDir(
  dir: string,
  model: ModelSpec,
  insideOwnHfRepo = false,
): Promise<LocalModelPaths | null> {
  try {
    const entries = await fs.readdir(dir);
    let modelPath: string | null = null;
    let mmprojPath: string | undefined;

    for (const name of entries) {
      if (!name.endsWith(".gguf")) continue;
      const lower = name.toLowerCase();
      if (lower.includes("mmproj")) {
        mmprojPath = `${dir}/${name}`;
      } else if (matchesModelFilename(name, model, insideOwnHfRepo)) {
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
export async function findLocalModel(
  model: ModelSpec,
  preScannedExternal?: DiscoveredGguf[],
): Promise<LocalModelPaths | null> {
  if (model.localPath) {
    try {
      if (await fs.exists(model.localPath)) {
        return { modelPath: model.localPath };
      }
    } catch {
      // Custom file moved or deleted
    }
    return null;
  }

  const candidates: Array<{ dir: string; ownRepo: boolean }> = [];

  if (process.dataDir) {
    candidates.push({ dir: `${process.dataDir}/models`, ownRepo: false });
  }

  const home = safeHomedir();
  const platform = detectPlatform();
  if (home) {
    if (platform === "macos") {
      candidates.push({ dir: `${home}/Library/Application Support/Stoa/models`, ownRepo: false });
      candidates.push({ dir: `${home}/Library/Caches/llama.cpp`, ownRepo: false });
    } else if (platform === "windows") {
      const localAppData = process.env.LOCALAPPDATA;
      if (localAppData) {
        candidates.push({ dir: `${localAppData}/Stoa/models`, ownRepo: false });
        candidates.push({ dir: `${localAppData}/llama.cpp`, ownRepo: false });
      }
    } else if (platform === "linux") {
      candidates.push({ dir: `${home}/.local/share/stoa/models`, ownRepo: false });
      candidates.push({ dir: `${home}/.cache/llama.cpp`, ownRepo: false });
    }

    const hfDir = `${home}/.cache/huggingface/hub/models--${model.hfRepo.replace("/", "--")}/snapshots`;
    try {
      const snaps = await fs.readdir(hfDir);
      for (const snap of snaps) {
        candidates.push({ dir: `${hfDir}/${snap}`, ownRepo: true });
      }
    } catch {
      // No HF snapshot cached yet
    }
  }

  for (const c of candidates) {
    const found = await findGgufInDir(c.dir, model, c.ownRepo);
    if (found) return found;
  }

  // Fallback: match against LM Studio / external GGUF caches already on disk
  const external = preScannedExternal ?? (await discoverExternalGgufs());
  const hit = external.find((g) => matchesModelFilename(g.name, model, false));
  if (hit) {
    return { modelPath: hit.path };
  }
  return null;
}

export async function scanCachedModels(models: ModelSpec[]): Promise<Record<string, LocalModelPaths>> {
  const found: Record<string, LocalModelPaths> = {};
  const external = await discoverExternalGgufs();
  await Promise.all(
    models.map(async (m) => {
      const hit = await findLocalModel(m, external);
      if (hit) found[m.id] = hit;
    }),
  );
  return found;
}

async function resolveLlamaServerBinary(): Promise<string> {
  const platform = detectPlatform();
  const runtimeBin = process.dataDir
    ? `${process.dataDir}/runtime/bin/${platform === "windows" ? "llama-server.exe" : "llama-server"}`
    : null;
  if (runtimeBin) {
    try {
      if (await fs.exists(runtimeBin)) return runtimeBin;
    } catch {
      // ignore
    }
  }
  if (platform === "windows") {
    for (const candidate of ["./bin/llama-server.exe", "bin\\llama-server.exe"]) {
      try {
        if (await fs.exists(candidate)) return candidate;
      } catch {
        // ignore
      }
    }
    return "llama-server.exe";
  }
  const home = os.homedir();
  const hostCandidates =
    platform === "macos"
      ? [
          "/Applications/Stoa.app/Contents/Resources/bin/llama-server",
          ...(home ? [`${home}/Applications/Stoa.app/Contents/Resources/bin/llama-server`] : []),
          "/opt/homebrew/bin/llama-server",
          "/usr/local/bin/llama-server",
        ]
      : ["./bin/llama-server", "/usr/local/bin/llama-server", "/usr/bin/llama-server"];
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

async function stopManagedEngineAndWait(timeoutMs = 2500): Promise<void> {
  const prev = activeChild;
  activeChild = null;
  activeModelId = null;
  if (!prev) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    try {
      prev.on("exit", finish);
      prev.kill();
    } catch {
      finish();
    }
  });
}

export function getManagedModelId(): string | null {
  return activeModelId;
}

let launchGen = 0;

export async function startManagedEngine(opts: EngineLaunchOptions): Promise<void> {
  if (!isDesktopPlatform()) {
    throw new Error("Local engine spawning is available on macOS, Windows, and Linux desktops. On mobile, connect to your LAN server or switch to Cloud.");
  }
  const myGen = ++launchGen;
  await stopManagedEngineAndWait();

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
    if (myGen !== launchGen) {
      throw new Error("Engine launch superseded by a newer request");
    }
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
      if (myGen !== launchGen) {
        throw new Error("Engine launch superseded by a newer request");
      }
      child = spawn(bin, args, { lines: true });
    }
  }

  if (myGen !== launchGen) {
    try { child.kill(); } catch { /* ignore */ }
    throw new Error("Engine launch superseded by a newer request");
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
    if (exited || activeChild !== child || myGen !== launchGen) {
      throw new Error("llama-server exited before becoming ready");
    }
    const status = await checkServerHealth(baseUrl);
    if (status.state === "online") {
      opts.onLog(`Ready: ${opts.model.name} on :${opts.port}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (activeChild === child) {
    stopManagedEngine();
  } else {
    try { child.kill(); } catch { /* ignore */ }
  }
  throw new Error("Timed out waiting for llama-server /health");
}
