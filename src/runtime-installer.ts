import * as fs from "fs/promises";
import os from "os";
import process, { run } from "process";
import { detectPlatform, type StoaPlatform } from "./platform";

export type CpuArch = "arm64" | "x64";
export type GpuBackend = "metal" | "cuda" | "vulkan" | "cpu";
export type RuntimeDepId = "llama-server" | "ffmpeg" | "whisper-cli" | "whisper-model";

export interface RuntimeEnvironment {
  platform: StoaPlatform;
  arch: CpuArch;
  gpu: GpuBackend;
  runtimeBinDir: string;
  modelsDir: string;
  label: string;
}

export interface RuntimeDepStatus {
  id: RuntimeDepId;
  installed: boolean;
  path: string | null;
  source: "runtime" | "bundled" | "system" | "none";
  sizeHint: string;
  optional: boolean;
}

export interface RuntimeInstallPlan {
  id: RuntimeDepId;
  strategy: "github-release" | "direct-url" | "pkg-manager";
  assetPattern?: string;
  repo?: string;
  url?: string;
  pkgCmd?: string[];
  binaryName: string;
  sizeHint: string;
}

export interface RuntimeInstallEvent {
  id: RuntimeDepId;
  phase: "checking" | "downloading" | "extracting" | "verifying" | "done" | "error";
  detail?: string;
}

export function getRuntimeBinDir(): string {
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return process.env.HOME ?? "";
    }
  })();
  if (process.dataDir) return `${process.dataDir}/runtime/bin`;
  return home ? `${home}/.stoa/runtime/bin` : "/tmp/stoa-runtime/bin";
}

export function getRuntimeModelsDir(): string {
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return process.env.HOME ?? "";
    }
  })();
  if (process.dataDir) return `${process.dataDir}/models`;
  return home ? `${home}/.cache/whisper` : "/tmp/stoa-models";
}

export async function detectRuntimeEnvironment(): Promise<RuntimeEnvironment> {
  const platform = detectPlatform();
  let arch: CpuArch = "x64";
  let gpu: GpuBackend = "cpu";

  if (platform === "ios" || platform === "android") {
    return {
      platform,
      arch: "arm64",
      gpu: "cpu",
      runtimeBinDir: getRuntimeBinDir(),
      modelsDir: getRuntimeModelsDir(),
      label: platform === "ios" ? "iOS arm64" : "Android arm64",
    };
  }

  if (platform === "windows") {
    const envArch = (process.env.PROCESSOR_ARCHITECTURE ?? "").toLowerCase();
    arch = envArch.includes("arm") ? "arm64" : "x64";
    try {
      const nv = await run("nvidia-smi", ["-L"], { timeoutMs: 1500 });
      gpu = nv.code === 0 ? "cuda" : "vulkan";
    } catch {
      gpu = "vulkan";
    }
  } else {
    try {
      const res = await run("/usr/bin/uname", ["-m"], { timeoutMs: 1500 });
      const raw = res.stdout.trim().toLowerCase();
      arch = raw === "arm64" || raw === "aarch64" ? "arm64" : "x64";
    } catch {
      arch = platform === "macos" ? "arm64" : "x64";
    }

    if (platform === "macos") {
      gpu = arch === "arm64" ? "metal" : "cpu";
    } else if (platform === "linux") {
      let hasCuda = false;
      try {
        const nv = await run("nvidia-smi", ["-L"], { timeoutMs: 1500 });
        hasCuda = nv.code === 0;
      } catch {
        hasCuda = false;
      }
      if (hasCuda) {
        gpu = "cuda";
      } else {
        const hasDri = await fs.exists("/dev/dri").catch(() => false);
        gpu = hasDri ? "vulkan" : "cpu";
      }
    }
  }

  const platName =
    platform === "macos" ? "macOS" : platform === "windows" ? "Windows" : "Linux";
  const gpuLabel =
    gpu === "metal"
      ? "Apple Metal"
      : gpu === "cuda"
        ? "NVIDIA CUDA"
        : gpu === "vulkan"
          ? "Vulkan"
          : "CPU";

  return {
    platform,
    arch,
    gpu,
    runtimeBinDir: getRuntimeBinDir(),
    modelsDir: getRuntimeModelsDir(),
    label: `${platName} ${arch} · ${gpuLabel}`,
  };
}

/**
 * Pure cross-platform dependency planner: picks the exact prebuilt asset
 * pattern or package-manager fallback for each OS × Arch × GPU target.
 */
export function resolveDepInstallPlan(
  id: RuntimeDepId,
  env: Pick<RuntimeEnvironment, "platform" | "arch" | "gpu">,
): RuntimeInstallPlan {
  const isWin = env.platform === "windows";
  const exe = isWin ? ".exe" : "";

  if (id === "llama-server") {
    let assetPattern = "bin-ubuntu-x64.tar.gz";
    if (env.platform === "macos") {
      assetPattern = env.arch === "arm64" ? "bin-macos-arm64" : "bin-macos-x64";
    } else if (isWin) {
      assetPattern =
        env.gpu === "cuda"
          ? "bin-win-cuda-cu12"
          : env.gpu === "vulkan"
            ? "bin-win-vulkan-x64"
            : "bin-win-cpu-x64";
    } else if (env.platform === "linux") {
      assetPattern =
        env.arch === "arm64"
          ? "bin-ubuntu-arm64"
          : env.gpu === "vulkan"
            ? "bin-ubuntu-vulkan-x64"
            : "bin-ubuntu-x64";
    }
    return {
      id,
      strategy: "github-release",
      repo: "ggml-org/llama.cpp",
      assetPattern,
      binaryName: `llama-server${exe}`,
      sizeHint: isWin && env.gpu === "cuda" ? "~120 MB" : "~35 MB",
    };
  }

  if (id === "whisper-model") {
    return {
      id,
      strategy: "direct-url",
      url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
      binaryName: "ggml-base.bin",
      sizeHint: "~142 MB",
    };
  }

  if (id === "whisper-cli") {
    if (isWin) {
      return {
        id,
        strategy: "github-release",
        repo: "ggml-org/whisper.cpp",
        assetPattern: env.arch === "arm64" ? "whisper-bin-arm64" : "whisper-bin-x64",
        binaryName: "whisper-cli.exe",
        sizeHint: "~18 MB",
      };
    }
    return {
      id,
      strategy: "pkg-manager",
      pkgCmd:
        env.platform === "macos"
          ? ["sh", "-c", "BREW=$(command -v brew || ([ -x /opt/homebrew/bin/brew ] && echo /opt/homebrew/bin/brew) || ([ -x /usr/local/bin/brew ] && echo /usr/local/bin/brew)); [ -n \"$BREW\" ] && \"$BREW\" install whisper-cpp || (echo 'Homebrew not found' >&2; exit 1)"]
          : ["sh", "-c", "command -v brew >/dev/null && brew install whisper-cpp || (echo 'Install whisper-cpp via your Linux package manager' >&2; exit 1)"],
      binaryName: "whisper-cli",
      sizeHint: "~12 MB",
    };
  }

  // ffmpeg
  if (env.platform === "macos") {
    return {
      id,
      strategy: "pkg-manager",
      pkgCmd: ["sh", "-c", "BREW=$(command -v brew || ([ -x /opt/homebrew/bin/brew ] && echo /opt/homebrew/bin/brew) || ([ -x /usr/local/bin/brew ] && echo /usr/local/bin/brew)); [ -n \"$BREW\" ] && \"$BREW\" install ffmpeg || (echo 'Homebrew not found' >&2; exit 1)"],
      binaryName: "ffmpeg",
      sizeHint: "~45 MB",
    };
  }
  return {
    id,
    strategy: "pkg-manager",
    pkgCmd: isWin
      ? ["powershell.exe", "-NoProfile", "-Command", "winget install -e --id Gyan.FFmpeg"]
      : ["sh", "-c", "command -v brew >/dev/null && brew install ffmpeg || (echo 'Please install ffmpeg via your Linux package manager (e.g. sudo apt install ffmpeg)' >&2; exit 1)"],
    binaryName: `ffmpeg${exe}`,
    sizeHint: "~45 MB",
  };
}

async function probeBinary(candidates: string[], probeArgs: string[]): Promise<string | null> {
  for (const c of candidates) {
    try {
      const res = await run(c, probeArgs, { timeoutMs: 1500 });
      if (res.code === 0 || (res.stdout + res.stderr).trim().length > 0) {
        return c;
      }
    } catch {
      // not installed
    }
  }
  return null;
}

export async function inspectRuntimeDependencies(): Promise<RuntimeDepStatus[]> {
  const binDir = getRuntimeBinDir();
  const modelsDir = getRuntimeModelsDir();
  const isWin = detectPlatform() === "windows";
  const exe = isWin ? ".exe" : "";

  const classify = (hit: string | null): RuntimeDepStatus["source"] => {
    if (!hit) return "none";
    if (hit.startsWith(binDir)) return "runtime";
    if (hit.includes("Stoa.app/Contents/Resources/bin")) return "bundled";
    return "system";
  };

  const [llamaHit, ffmpegHit, whisperHit] = await Promise.all([
    probeBinary(
      [
        `${binDir}/llama-server${exe}`,
        "/Applications/Stoa.app/Contents/Resources/bin/llama-server",
        "/opt/homebrew/bin/llama-server",
        "/usr/local/bin/llama-server",
        `llama-server${exe}`,
      ],
      ["--version"],
    ),
    probeBinary(
      [
        `${binDir}/ffmpeg${exe}`,
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
        `ffmpeg${exe}`,
      ],
      ["-version"],
    ),
    probeBinary(
      [
        `${binDir}/whisper-cli${exe}`,
        "/opt/homebrew/bin/whisper-cli",
        "/usr/local/bin/whisper-cli",
        "/usr/bin/whisper-cli",
        `whisper-cli${exe}`,
      ],
      ["-h"],
    ),
  ]);

  let whisperModelPath: string | null = null;
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return process.env.HOME ?? "";
    }
  })();
  for (const dir of [modelsDir, home ? `${home}/.cache/whisper` : ""].filter(Boolean)) {
    try {
      const entries = await fs.readdir(dir);
      const found = entries.find(
        (n) => n.toLowerCase().includes("ggml-") && n.toLowerCase().endsWith(".bin"),
      );
      if (found) {
        whisperModelPath = `${dir}/${found}`;
        break;
      }
    } catch {
      // skip
    }
  }

  return [
    {
      id: "llama-server",
      installed: Boolean(llamaHit),
      path: llamaHit,
      source: classify(llamaHit),
      sizeHint: "~35 MB",
      optional: false,
    },
    {
      id: "ffmpeg",
      installed: Boolean(ffmpegHit),
      path: ffmpegHit,
      source: classify(ffmpegHit),
      sizeHint: "~45 MB",
      optional: true,
    },
    {
      id: "whisper-cli",
      installed: Boolean(whisperHit),
      path: whisperHit,
      source: classify(whisperHit),
      sizeHint: "~12 MB",
      optional: true,
    },
    {
      id: "whisper-model",
      installed: Boolean(whisperModelPath),
      path: whisperModelPath,
      source: whisperModelPath ? "runtime" : "none",
      sizeHint: "~142 MB",
      optional: true,
    },
  ];
}

async function resolveGithubReleaseAssetUrl(
  repo: string,
  assetPattern: string,
): Promise<{ url: string; name: string }> {
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const res = await run(
    "curl",
    ["-fsSL", "-H", "Accept: application/vnd.github+json", apiUrl],
    { timeoutMs: 20_000 },
  );
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `GitHub API failed (${res.code})`);
  }
  const data = JSON.parse(res.stdout) as {
    assets?: Array<{ name: string; browser_download_url: string }>;
  };
  const match = (data.assets ?? []).find(
    (a) =>
      a.name.toLowerCase().includes(assetPattern.toLowerCase()) &&
      (a.name.endsWith(".zip") || a.name.endsWith(".tar.gz")),
  );
  if (!match) {
    throw new Error(`No prebuilt asset matching "${assetPattern}" in ${repo}`);
  }
  return { url: match.browser_download_url, name: match.name };
}

async function installSingleDependency(
  id: RuntimeDepId,
  env: RuntimeEnvironment,
  onEvent?: (ev: RuntimeInstallEvent) => void,
): Promise<void> {
  const plan = resolveDepInstallPlan(id, env);
  await fs.mkdir(env.runtimeBinDir, { recursive: true });
  await fs.mkdir(env.modelsDir, { recursive: true });

  if (plan.strategy === "direct-url" && plan.url) {
    const dest = `${env.modelsDir}/${plan.binaryName}`;
    onEvent?.({ id, phase: "downloading", detail: `${plan.binaryName} (${plan.sizeHint})` });
    const dl = await run("curl", ["-fSL", "-C", "-", "-o", dest, plan.url], {
      timeoutMs: 300_000,
    });
    if (dl.code !== 0) {
      throw new Error(dl.stderr.trim() || `Download failed (${dl.code})`);
    }
    onEvent?.({ id, phase: "done", detail: dest });
    return;
  }

  if (plan.strategy === "github-release" && plan.repo && plan.assetPattern) {
    onEvent?.({ id, phase: "checking", detail: `${plan.repo} (${plan.assetPattern})` });
    const asset = await resolveGithubReleaseAssetUrl(plan.repo, plan.assetPattern);
    const archivePath = `${env.runtimeBinDir}/${asset.name}`;
    onEvent?.({ id, phase: "downloading", detail: `${asset.name} (${plan.sizeHint})` });
    const dl = await run("curl", ["-fSL", "-C", "-", "-o", archivePath, asset.url], {
      timeoutMs: 300_000,
    });
    if (dl.code !== 0) {
      throw new Error(dl.stderr.trim() || `Download failed (${dl.code})`);
    }

    onEvent?.({ id, phase: "extracting", detail: asset.name });
    let extractCode = 0;
    let extractErr = "";
    if (asset.name.endsWith(".tar.gz")) {
      const ext = await run(
        "tar",
        ["-xzf", archivePath, "-C", env.runtimeBinDir, "--strip-components=1"],
        { timeoutMs: 60_000 },
      );
      if (ext.code !== 0) {
        // Fallback without --strip-components if archive is flat
        const ext2 = await run("tar", ["-xzf", archivePath, "-C", env.runtimeBinDir], {
          timeoutMs: 60_000,
        });
        extractCode = ext2.code ?? -1;
        extractErr = ext2.stderr.trim();
      }
    } else if (env.platform === "windows") {
      const escArchive = archivePath.replaceAll("'", "''");
      const escDest = env.runtimeBinDir.replaceAll("'", "''");
      const psScript = [
        `Expand-Archive -Force '${escArchive}' '${escDest}'`,
        `Get-ChildItem -Path '${escDest}' -Recurse -File -Include '*.exe','*.dll' | ForEach-Object { if ($_.DirectoryName -ne '${escDest}') { Move-Item -Force $_.FullName '${escDest}' } }`,
      ].join("; ");
      const ext = await run(
        "powershell.exe",
        ["-NoProfile", "-Command", psScript],
        { timeoutMs: 60_000 },
      );
      extractCode = ext.code ?? -1;
      extractErr = ext.stderr.trim();
    } else {
      const ext = await run("unzip", ["-o", "-j", archivePath, "-d", env.runtimeBinDir], {
        timeoutMs: 60_000,
      });
      extractCode = ext.code ?? -1;
      extractErr = ext.stderr.trim();
    }
    await fs.unlink(archivePath).catch(() => undefined);

    if (extractCode !== 0) {
      throw new Error(extractErr || `Archive extraction failed (exit ${extractCode})`);
    }

    const expectedBin = `${env.runtimeBinDir}/${plan.binaryName}`;
    if (!(await fs.exists(expectedBin).catch(() => false))) {
      throw new Error(`Extracted archive did not contain expected binary: ${plan.binaryName}`);
    }

    if (env.platform === "macos") {
      await run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", env.runtimeBinDir], {
        timeoutMs: 5000,
      }).catch(() => undefined);
    }
    if (env.platform !== "windows") {
      await run("/bin/chmod", ["755", expectedBin], {
        timeoutMs: 3000,
      }).catch(() => undefined);
    }

    onEvent?.({ id, phase: "done", detail: expectedBin });
    return;
  }

  if (plan.strategy === "pkg-manager" && plan.pkgCmd && plan.pkgCmd.length > 0) {
    onEvent?.({ id, phase: "downloading", detail: plan.pkgCmd.join(" ") });
    const [cmd, ...args] = plan.pkgCmd;
    const res = await run(cmd, args, { timeoutMs: 300_000 });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || `${cmd} exited with code ${res.code}`);
    }
    onEvent?.({ id, phase: "done" });
  }
}

/**
 * Installs requested runtime dependencies sequentially, adapting each item to
 * the detected OS, CPU architecture, and GPU backend.
 */
export async function installRuntimeDependencies(
  ids: RuntimeDepId[],
  onEvent?: (ev: RuntimeInstallEvent) => void,
): Promise<{ installed: RuntimeDepId[]; failed: Array<{ id: RuntimeDepId; error: string }> }> {
  const env = await detectRuntimeEnvironment();
  const installed: RuntimeDepId[] = [];
  const failed: Array<{ id: RuntimeDepId; error: string }> = [];

  for (const id of ids) {
    try {
      await installSingleDependency(id, env, onEvent);
      installed.push(id);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      onEvent?.({ id, phase: "error", detail: error });
      failed.push({ id, error });
    }
  }
  return { installed, failed };
}
