import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, spawn } from "process";
import { checkServerHealth } from "./client";
import {
  BACKEND_DRIVERS,
  buildFermionArgs,
  buildLlamaArgs,
  buildMlxArgs,
  resolveEffectiveBackend,
} from "./backends";
import { parseGgufHeader, type GgufHeaderMetadata } from "@stoa/inference/gguf-header";
import type { ContextMode } from "./fit";
import { splitGgufParts } from "./hf-search";
import { downloadHfFile, hfFileUrl, modelDownloadIo } from "./model-file-download";
import type { ModelSpec } from "./models";
import { detectPlatform, isDesktopPlatform } from "../platform";
import { getRuntimeBinDir, toSpawnCommand } from "../runtime-installer";
import type { EngineBackend, ServerStatus } from "../types";
import type { SpecMode } from "@stoa/inference/auto-tuner";

export type { SpecMode };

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
let activeDownloadChild: ChildProcess | null = null;
let downloadGen = 0;

export interface DownloadProgress {
  modelId: string;
  percent: number;
  detail: string;
}

export function cancelActiveDownload(): boolean {
  downloadGen++;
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
          // A downloaded engine runs below a PowerShell launcher, whose own memory says nothing
          [
            "-NoProfile",
            "-Command",
            `$c = Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Where-Object Name -eq 'llama-server.exe' | Select-Object -First 1; if ($c) { $c.WorkingSetSize } else { (Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64 }`,
          ],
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
  const localAppData = process.env.LOCALAPPDATA?.replaceAll("\\", "/");
  if (localAppData) {
    roots.push(
      { dir: `${localAppData}/Stoa/models`, source: "Stoa" },
      { dir: `${localAppData}/llama.cpp`, source: "llama.cpp" },
      { dir: `${localAppData}/LM Studio/models`, source: "LM Studio" },
    );
  }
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

/** The sanitized file basename of a repo path such as `Q4_K_M/model-00001-of-00002.gguf`. */
function repoFileName(rawPath: string): string {
  const base = rawPath.split(/[/\\]/).filter(Boolean).pop() ?? "";
  if (!base || base === "." || base === ".." || base.includes("..")) {
    throw new Error(`Invalid model filename in repo path: ${rawPath}`);
  }
  return base;
}

export function buildResumableDownloadArgs(
  model: ModelSpec,
  destPath: string,
  repoPath = model.hfFileHint,
  url = hfFileUrl(model.hfRepo, repoPath),
): { url: string; args: string[] } {
  return {
    url,
    args: [
      "-fSL",
      // A transfer that stands still for a minute ends; the next attempt goes on from there
      ...["--connect-timeout", "30", "--speed-limit", "1024", "--speed-time", "60"],
      ...["-C", "-", "--progress-bar", "-o", destPath, url],
    ],
  };
}

/** Downloads one file; `onLine` gets curl's progress lines with the percentage when there is one. */
function downloadFile(
  args: string[],
  onLine: (line: string, percent?: number) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("curl", args, { lines: true });
    activeDownloadChild = child;
    child.on("stderr", (line) => {
      const t = line.trim();
      if (!t) return;
      const pctMatch = t.match(/(\d+(?:\.\d+)?)%/);
      onLine(t.slice(0, 64), pctMatch ? Math.min(100, parseFloat(pctMatch[1])) : undefined);
    });
    child.on("exit", (res) => {
      if (activeDownloadChild === child) activeDownloadChild = null;
      if (res.code === 0) {
        resolve();
      } else {
        reject(new Error(res.code === null ? "Download cancelled" : `curl exited with code ${res.code}`));
      }
    });
  });
}

/**
 * Downloads a model GGUF, every part of it when it is split, into Stoa's local
 * model directory with HTTP Range resume (`curl -C -`) so interrupted multi-GB
 * transfers never start over. A file is put in place only after its checksum was
 * checked. Resolves with the path to load.
 */
export async function downloadModelResumable(
  model: ModelSpec,
  onProgress: (line: string, progress?: DownloadProgress) => void,
): Promise<string> {
  if (!isDesktopPlatform()) {
    throw new Error("Resumable GGUF download is only available on desktop.");
  }
  cancelActiveDownload();
  const gen = downloadGen;
  const home = safeHomedir();
  const dir = process.dataDir
    ? `${process.dataDir}/models`
    : `${home ?? "."}/Library/Application Support/Stoa/models`;
  await fs.mkdir(dir, { recursive: true });

  onProgress(`Downloading ${model.name} (resumable)…`, {
    modelId: model.id,
    percent: 0,
    detail: "Connecting…",
  });
  const parts = splitGgufParts(model.hfFileHint);
  let revision: string | undefined;
  const stopIfCancelled = () => {
    if (gen !== downloadGen) throw new Error("Download cancelled");
  };
  for (const [i, repoPath] of parts.entries()) {
    stopIfCancelled();
    const label = parts.length > 1 ? ` (${i + 1}/${parts.length})` : "";
    const report = (line: string, filePercent: number, detail?: string) => {
      const percent = Math.round((i * 100 + filePercent) / parts.length);
      onProgress(line, { modelId: model.id, percent, detail: `${detail ?? `${percent}%`}${label}` });
    };
    revision = await downloadHfFile(
      {
        repo: model.hfRepo,
        path: repoPath,
        destPath: `${dir}/${repoFileName(repoPath)}`,
        revision,
        keepExisting: parts.length > 1,
      },
      {
        ...modelDownloadIo,
        fetchTo: async (url, partPath) => {
          stopIfCancelled();
          const { args } = buildResumableDownloadArgs(model, partPath, repoPath, url);
          await downloadFile(args, (line, filePercent) => {
            if (filePercent === undefined) onProgress(line);
            else report(line, filePercent);
          });
        },
        rename: async (from, to) => {
          stopIfCancelled();
          await modelDownloadIo.rename(from, to);
        },
      },
      () => report(`Checking ${model.name}…`, 100, "Checking…"),
    );
  }
  onProgress(`Downloaded ${model.name}`, { modelId: model.id, percent: 100, detail: "Done" });
  return `${dir}/${repoFileName(parts[0])}`;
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
  const hintLower = repoFileName(model.hfFileHint).toLowerCase();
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

/**
 * Whether an `mmproj` file belongs to a model. In a directory shared by several
 * models its name must carry the model's or repository's name.
 */
export function matchesMmprojFilename(
  fileName: string,
  model: ModelSpec,
  insideOwnHfRepo = false,
): boolean {
  const lower = fileName.toLowerCase();
  if (!lower.endsWith(".gguf") || !lower.includes("mmproj")) return false;
  if (insideOwnHfRepo) return true;
  const file = normalizeModelToken(fileName);
  const repoName = (model.hfRepo.split("/").pop() ?? "").replace(/-gguf$/i, "");
  return [repoName, model.id.replace(/-moe$/, ""), model.name.replace(/-qat$/i, "")]
    .map(normalizeModelToken)
    .some((identity) => identity.length >= 6 && file.includes(identity));
}

/** Picks a model's files from one directory listing; a split model counts only when complete. */
export function pickModelFiles(
  entries: string[],
  model: ModelSpec,
  insideOwnHfRepo = false,
): { model: string; mmproj?: string } | null {
  const present = new Set(entries);
  const names = entries
    .filter((name) => matchesModelFilename(name, model, insideOwnHfRepo))
    .filter((name) => {
      const parts = splitGgufParts(name);
      return parts[0] === name && parts.every((p) => present.has(p));
    });
  const hint = repoFileName(model.hfFileHint).toLowerCase();
  const chosen = names.find((name) => name.toLowerCase() === hint) ?? names[names.length - 1];
  if (!chosen) return null;
  return {
    model: chosen,
    mmproj: entries.find((name) => matchesMmprojFilename(name, model, insideOwnHfRepo)),
  };
}

async function findGgufInDir(
  dir: string,
  model: ModelSpec,
  insideOwnHfRepo = false,
): Promise<LocalModelPaths | null> {
  try {
    const picked = pickModelFiles(await fs.readdir(dir), model, insideOwnHfRepo);
    if (!picked) return null;
    return {
      modelPath: `${dir}/${picked.model}`,
      mmprojPath: picked.mmproj ? `${dir}/${picked.mmproj}` : undefined,
    };
  } catch {
    // Directory missing or unreadable
  }
  return null;
}

/** Same model on disk; the numbered parts of a split model count as one. */
export function isSameModelFile(a: string, b: string): boolean {
  const key = (p: string) => p.replace(/\\/g, "/").replace(/-\d{5}-of-\d{5}(?=\.gguf$)/i, "");
  return key(a) === key(b);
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
  const paths = new Set(external.map((g) => g.path));
  const hit = external.find((g) => {
    if (!matchesModelFilename(g.name, model, false)) return false;
    const parts = splitGgufParts(g.path);
    return parts[0] === g.path && parts.every((p) => paths.has(p));
  });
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
  const runtimeBin = `${getRuntimeBinDir()}/${platform === "windows" ? "llama-server.exe" : "llama-server"}`;
  try {
    if (await fs.exists(runtimeBin)) return runtimeBin;
  } catch {
    // ignore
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

async function resolveFermionBinary(): Promise<string> {
  const home = safeHomedir();
  const candidates = [
    ...(home ? [`${home}/.cargo/bin/fermion`, `${home}/.local/bin/fermion`] : []),
    "/opt/homebrew/bin/fermion",
    "/usr/local/bin/fermion",
    "/usr/bin/fermion",
  ];
  for (const bin of candidates) {
    try {
      if (await fs.exists(bin)) return bin;
    } catch {
      // ignore
    }
  }
  return "fermion";
}

async function resolveMlxServerBinary(): Promise<string> {
  const home = safeHomedir();
  const candidates = [
    ...(home
      ? [
          `${home}/.local/bin/mlx_lm.server`,
          `${home}/.pyenv/shims/mlx_lm.server`,
          `${home}/miniconda3/bin/mlx_lm.server`,
          `${home}/miniforge3/bin/mlx_lm.server`,
          `${home}/anaconda3/bin/mlx_lm.server`,
          `${home}/.venv/bin/mlx_lm.server`,
        ]
      : []),
    "/opt/homebrew/bin/mlx_lm.server",
    "/usr/local/bin/mlx_lm.server",
  ];
  for (const bin of candidates) {
    try {
      if (await fs.exists(bin)) return bin;
    } catch {
      // ignore
    }
  }
  return "mlx_lm.server";
}

/**
 * Reads only the leading 64 KB of a local `.gguf` file via OS slice (`dd` on Unix,
 * `File.OpenRead` on Windows) and parses GGUF v2/v3 KV metadata without loading
 * multi-GB weights into memory.
 */
export async function readGgufHeaderFromFile(filePath: string): Promise<GgufHeaderMetadata | null> {
  if (!isDesktopPlatform() || !filePath.trim()) return null;
  const plat = detectPlatform();
  try {
    const b64 = await new Promise<string>((resolve) => {
      let out = "";
      const child =
        plat === "windows"
          ? spawn(
              "powershell.exe",
              [
                "-NoProfile",
                "-Command",
                `[Console]::InputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; $p=[Console]::In.ReadLine(); if ($p) { $s=[System.IO.File]::OpenRead($p); try { $b=New-Object byte[] 65536; $n=$s.Read($b,0,65536); [Convert]::ToBase64String($b,0,$n) } finally { $s.Dispose() } }`,
              ],
              { lines: true, stdin: "pipe", timeoutMs: 3000 },
            )
          : spawn(
              "/bin/sh",
              ["-c", 'dd if="$1" bs=65536 count=1 2>/dev/null | base64', "_", filePath],
              { lines: true, timeoutMs: 3000 },
            );
      if (plat === "windows") {
        child.write(`${filePath}\n`);
        child.end();
      }
      child.on("stdout", (line) => {
        out += line.trim();
      });
      child.on("exit", () => resolve(out));
    });
    if (!b64) return null;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return parseGgufHeader(bytes);
  } catch {
    return null;
  }
}

export function buildEngineArgs(
  opts: Pick<
    EngineLaunchOptions,
    "model" | "port" | "contextMode" | "specMode" | "cpuMoeOffload" | "ecoMode" | "slotSavePath"
  >,
  local: LocalModelPaths | null,
): string[] {
  return buildLlamaArgs(opts, local);
}

/** `nsh` terminates the child Job Object on Windows as well as POSIX processes directly. */
function killEngineProcess(child: ChildProcess): void {
  child.kill();
}

export function stopManagedEngine(): void {
  if (activeChild) {
    try {
      killEngineProcess(activeChild);
    } catch {
      // ignore already exited
    }
    activeChild = null;
  }
}

async function stopManagedEngineAndWait(timeoutMs = 2500): Promise<void> {
  const prev = activeChild;
  activeChild = null;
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
      killEngineProcess(prev);
    } catch {
      finish();
    }
  });
}

let launchGen = 0;

/** The engine program itself could not be found or started. */
export class EngineMissingError extends Error {}

const GRANTED_UNIX_ENGINE_PATHS = new Set([
  "/Applications/Stoa.app/Contents/Resources/bin/llama-server",
  "/opt/homebrew/bin/llama-server",
  "/usr/local/bin/llama-server",
  "/usr/bin/llama-server",
  "/opt/homebrew/bin/fermion",
  "/usr/local/bin/fermion",
  "/usr/bin/env",
]);

function spawnEngine(command: string, args: string[]): ChildProcess {
  try {
    if (detectPlatform() !== "windows" && command.startsWith("/") && !GRANTED_UNIX_ENGINE_PATHS.has(command)) {
      return spawn("/usr/bin/env", [command, ...args], { lines: true });
    }
    return spawn(command, args, { lines: true });
  } catch (err) {
    throw new EngineMissingError(err instanceof Error ? err.message : String(err));
  }
}

const PORT_RELEASE_CHECKS = 5;
/** What `checkServerHealth` reports while the model list cannot be read. */
const PLACEHOLDER_MODEL_NAME = "llama-server";

/** Fails when another server answers on the port; a server just stopped gets a moment to release it. */
export async function assertPortFree(
  port: number,
  probe: () => Promise<ServerStatus>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const status = await probe();
    if (status.state !== "online" && !status.detail.startsWith("HTTP ")) return;
    if (attempt === PORT_RELEASE_CHECKS) {
      const named = status.state === "online" && status.modelName !== PLACEHOLDER_MODEL_NAME;
      const who = named ? ` (${status.modelName})` : "";
      throw new Error(
        `Port ${port} is already used by another server${who}. Quit it or choose another port, then start again.`,
      );
    }
    await sleep(500);
  }
}

/** Bytes of a model that llama-server or mlx has put in the Hugging Face or llama.cpp cache so far. */
async function measureDownloadedBytes(repos: string[]): Promise<number> {
  const home = safeHomedir();
  if (!home) return 0;
  const sizeOf = async (dir: string, accepts: (name: string) => boolean): Promise<number> => {
    const names = (await fs.readdir(dir).catch((): string[] => [])).filter(accepts);
    const sizes = await Promise.all(names.map((n) => fs.stat(`${dir}/${n}`).then((st) => st.size, () => 0)));
    return sizes.reduce((sum, n) => sum + n, 0);
  };
  const totals = await Promise.all(
    repos.flatMap((repo) => {
      const flat = repo.replace("/", "_");
      return [
        sizeOf(`${home}/.cache/huggingface/hub/models--${repo.replace("/", "--")}/blobs`, () => true),
        sizeOf(`${home}/Library/Caches/llama.cpp`, (n) => n.startsWith(flat)),
        sizeOf(`${home}/.cache/llama.cpp`, (n) => n.startsWith(flat)),
      ];
    }),
  );
  return totals.reduce((sum, n) => sum + n, 0);
}

const START_TIMEOUT_MS = 10 * 60_000;

export interface EngineReadinessOptions {
  /** The model id `/v1/models` must report, or null when the server cannot be asked. */
  expectedModel: string | null;
  isAlive: () => boolean;
  probe: () => Promise<ServerStatus>;
  downloadedBytes: () => Promise<number>;
  /** Human-readable server label for error messages (default: "local inference server"). */
  serverLabel?: string;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Resolves once the started server is healthy and serves the expected model.
 * The timeout restarts whenever the model download grows, so only a stalled
 * download or load ends the wait.
 */
export async function waitForEngineReady(opts: EngineReadinessOptions): Promise<void> {
  const label = opts.serverLabel ?? "llama-server";
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? START_TIMEOUT_MS;
  let bytes = await opts.downloadedBytes();
  let lastProgress = now();
  while (now() - lastProgress < timeoutMs) {
    if (!opts.isAlive()) throw new Error(`${label} exited before becoming ready`);
    const status = await opts.probe();
    if (!opts.isAlive()) throw new Error(`${label} exited before becoming ready`);
    if (status.state === "online") {
      if (opts.expectedModel === null || status.modelName === opts.expectedModel) return;
      if (status.modelName !== PLACEHOLDER_MODEL_NAME) {
        throw new Error(
          `The server on this port runs ${status.modelName}, not ${opts.expectedModel}. Quit it or choose another port.`,
        );
      }
    }
    const current = await opts.downloadedBytes();
    if (current !== bytes) {
      bytes = current;
      lastProgress = now();
    }
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for ${label} /health`);
}

export async function startManagedEngine(opts: EngineLaunchOptions): Promise<void> {
  if (!isDesktopPlatform()) {
    throw new Error("Local engine spawning is available on macOS, Windows, and Linux desktops. On mobile, connect to your LAN server or switch to Cloud.");
  }
  const myGen = ++launchGen;
  await stopManagedEngineAndWait();
  await assertPortFree(opts.port, () => checkServerHealth(`http://127.0.0.1:${opts.port}`));

  let child: ChildProcess;

  const effectiveBackend = resolveEffectiveBackend(opts.model, opts.backend, detectPlatform());
  const driver = BACKEND_DRIVERS[effectiveBackend];
  if (effectiveBackend === "fermion") {
    opts.onLog(`Starting Fermion server for ${opts.model.name}…`);
    const fermionBin = await resolveFermionBinary();
    if (myGen !== launchGen) {
      throw new Error("Engine launch superseded by a newer request");
    }
    const fermionArgs = buildFermionArgs(opts.model, opts.port, opts.contextMode, Boolean(opts.ecoMode));
    child = spawnEngine(fermionBin, fermionArgs);
  } else if (effectiveBackend === "mlx") {
    opts.onLog(`Starting Apple MLX server for ${opts.model.name}…`);
    const mlxBin = await resolveMlxServerBinary();
    if (myGen !== launchGen) {
      throw new Error("Engine launch superseded by a newer request");
    }
    child = spawnEngine(mlxBin, buildMlxArgs(opts.model, opts.port));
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
      const command = toSpawnCommand(bin, args);
      child = spawnEngine(command.cmd, command.args);
    }
  }

  if (myGen !== launchGen) {
    try { killEngineProcess(child); } catch { /* ignore */ }
    throw new Error("Engine launch superseded by a newer request");
  }

  activeChild = child;

  let exited = false;
  let lastErrorLine = "";
  child.on("stderr", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (/error|failed|unable|cannot/i.test(trimmed)) lastErrorLine = trimmed.slice(0, 240);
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
    }
    opts.onExit(res.code ?? null);
  });

  const baseUrl = `http://127.0.0.1:${opts.port}`;
  const repos = [opts.model.hfRepo, opts.model.draftHfRepo].filter((r): r is string => Boolean(r));
  try {
    await waitForEngineReady({
      expectedModel: driver.reportsAliasModelId ? opts.model.id : null,
      serverLabel:
        effectiveBackend === "fermion"
          ? "fermion"
          : effectiveBackend === "mlx"
            ? "mlx_lm.server"
            : "llama-server",
      isAlive: () => !exited && activeChild === child && myGen === launchGen,
      probe: () => checkServerHealth(baseUrl),
      downloadedBytes: () => measureDownloadedBytes(repos),
    });
  } catch (err) {
    if (activeChild === child) {
      stopManagedEngine();
    } else {
      try { killEngineProcess(child); } catch { /* ignore */ }
    }
    throw exited && lastErrorLine ? new Error(lastErrorLine) : err;
  }
  opts.onLog(`Ready: ${opts.model.name} on :${opts.port}`);
}
