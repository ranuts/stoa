import * as fs from "fs/promises";
import os from "os";
import process, { run } from "process";
import { detectPlatform, escapePsSingle, findJsRuntime, safeHomedir, type StoaPlatform, toUnixExecCommand } from "./platform";

export type CpuArch = "arm64" | "x64";
export type GpuBackend = "metal" | "cuda" | "vulkan" | "cpu";
export type RuntimeDepId = "llama-server" | "bun" | "ffmpeg" | "whisper-cli" | "whisper-model";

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
  strategy: "github-release" | "direct-url" | "pkg-manager" | "unavailable";
  /** Files to download, each checked against its sha256 before use. */
  downloads?: Array<PinnedAsset & { url: string }>;
  /** Why this target cannot be installed automatically (`strategy: "unavailable"`). */
  reason?: string;
  pkgCmd?: string[];
  binaryName: string;
  sizeHint: string;
}

export interface PinnedAsset {
  name: string;
  size: number;
  sha256: string;
}

interface PinnedRelease {
  tag: string;
  /** The first archive holds the binary; CUDA builds add their runtime libraries. */
  assets: PinnedAsset[];
}

/**
 * Sizes and digests read from the GitHub releases API on 2026-12-27. `b13368` is
 * the build llama.cpp's stable `v1.2.0` release names in its `nightly-tag.txt`
 * (that release itself carries no binaries). Intel Mac builds stopped being
 * published before it, so that target stays on an older build.
 */
const LLAMA_RELEASES: Record<string, PinnedRelease> = {
  "macos-arm64": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-macos-arm64.tar.gz", size: 17_629_551, sha256: "615d610946ca893197d29d6fe4fced29db4a65aafc06c6883617902cdf8b066c" },
    ],
  },
  "macos-x64": {
    tag: "b13132",
    assets: [
      { name: "llama-b13132-bin-macos-x64.tar.gz", size: 12_840_545, sha256: "74bfdbd08e8443ed6773c5027c9b2b9b71a5c557da68e95fffae665fa7d7cc34" },
    ],
  },
  "linux-x64-cpu": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-ubuntu-x64.tar.gz", size: 24_501_903, sha256: "20bc773e5520fd593df1cd7f51d9845f4b7e565296fbda940db739727358ba83" },
    ],
  },
  "linux-x64-vulkan": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-ubuntu-vulkan-x64.tar.gz", size: 29_003_767, sha256: "cf3808175fe69d93f2b5283a9585638603cb61a7b4e6bb7e03fc2f8994ebddd5" },
    ],
  },
  "linux-x64-cuda": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-ubuntu-cuda-12.8-x64.tar.gz", size: 242_645_820, sha256: "ded84158a9ea5af84349398dee449a17ab266584a2aa77ddfd1cf8dd7729cf82" },
      { name: "cudart-llama-b13368-bin-ubuntu-cuda-12.8-x64.tar.gz", size: 594_379_620, sha256: "c9bd3c9415eecbd5295e160845264d153e6715977be83b3469130d2900f5bc22" },
    ],
  },
  "linux-arm64-cpu": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-ubuntu-arm64.tar.gz", size: 19_904_357, sha256: "d8d87879ea308f4f3e6bfcd2ed2b913e39da20d1da890958607be6aa51494580" },
    ],
  },
  "linux-arm64-vulkan": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-ubuntu-vulkan-arm64.tar.gz", size: 24_392_530, sha256: "fc115b1915440b027e787cbeb323afca71c79f461ac3e264f0df744b0c4f31be" },
    ],
  },
  "linux-arm64-cuda": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-ubuntu-cuda-13.5-arm64.tar.gz", size: 222_838_975, sha256: "0fbf1afb636afa30ec80a8b9c2befd03c2a1e73d4fa9ebd3778fa2d69ff2242e" },
      { name: "cudart-llama-b13368-bin-ubuntu-cuda-13.5-arm64.tar.gz", size: 559_874_467, sha256: "256a0f9dd41147b7d6cee13a6f949b3d6a3500123a3b187695cec4566cb3257d" },
    ],
  },
  "windows-x64-cpu": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-win-cpu-x64.zip", size: 27_446_602, sha256: "6ddc1b22f4d41c191097cb1474e6ccc64d76f006c2b178cb04c61e64cddc103f" },
    ],
  },
  "windows-x64-vulkan": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-win-vulkan-x64.zip", size: 30_696_248, sha256: "77549767d85ad0fa04d8c5823394baad7b24ee032e2f444b065c65d51e125a07" },
    ],
  },
  "windows-x64-cuda": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-win-cuda-12.4-x64.zip", size: 389_543_210, sha256: "3295675782a69300436556f588fc56c3bd09200c6c9a259aca1114c0bcd56654" },
      { name: "cudart-llama-bin-win-cuda-12.4-x64.zip", size: 391_443_627, sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6" },
    ],
  },
  "windows-arm64-cpu": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-win-cpu-arm64.zip", size: 15_285_060, sha256: "657c75770f99e64ad1be8714244af0889e68fa77cb12fc080867e497286c7598" },
    ],
  },
  "windows-arm64-vulkan": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-win-vulkan-arm64.zip", size: 18_888_251, sha256: "2ec662c8493b390b331fd7ac5162a7841f8c41555422f30767326817c0947400" },
    ],
  },
  "windows-arm64-cuda": {
    tag: "b13368",
    assets: [
      { name: "llama-b13368-bin-win-cuda-13.5-arm64.zip", size: 216_817_086, sha256: "f3c6af15f4eedbeeb960a9c926150a4ef8585be1f25088a3e18315959ecfa53c" },
      { name: "cudart-llama-bin-win-cuda-13.5-arm64.zip", size: 278_821_062, sha256: "f89e7b2457f627d052dd99f42205ddfd01964454809754cdc649cffc74320dca" },
    ],
  },
};

/** `v1.9.6` has no assets; its prebuilt archives are published under `b5907`. macOS has no CLI archive. */
const WHISPER_RELEASES: Record<string, PinnedRelease> = {
  "linux-x64": {
    tag: "b5907",
    assets: [
      { name: "whisper-bin-ubuntu-x64.tar.gz", size: 10_413_708, sha256: "a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd" },
    ],
  },
  "linux-arm64": {
    tag: "b5907",
    assets: [
      { name: "whisper-bin-ubuntu-arm64.tar.gz", size: 4_623_550, sha256: "da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef" },
    ],
  },
  "windows-x64": {
    tag: "b5907",
    assets: [
      { name: "whisper-bin-x64.zip", size: 9_168_428, sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b" },
    ],
  },
  "windows-arm64": {
    tag: "b5907",
    assets: [
      { name: "whisper-bin-win-cpu-arm64.zip", size: 4_379_517, sha256: "4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd" },
    ],
  },
};

/** From the GitHub releases API on 2026-12-27. The baseline builds also run on older x64 processors. */
const BUN_TAG = "bun-v1.5.0";
const BUN_ASSETS: Record<string, PinnedAsset> = {
  "macos-arm64": { name: "bun-darwin-aarch64.zip", size: 67_869_248, sha256: "f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67" },
  "macos-x64": { name: "bun-darwin-x64-baseline.zip", size: 72_715_989, sha256: "4a680c67c2534ead464546ef32f541a74de6559790ff9876e029e937d0dfc4ec" },
  "linux-arm64": { name: "bun-linux-aarch64.zip", size: 76_281_633, sha256: "24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159" },
  "linux-x64": { name: "bun-linux-x64-baseline.zip", size: 79_855_524, sha256: "95e57eecbe15d4570b0353bad0e9eee33656c8a4e533aee867781adbe2da701d" },
  "windows-arm64": { name: "bun-windows-aarch64.zip", size: 77_585_480, sha256: "57487677cf4310a3770b6eab8758611cb267a40b50df5f13eefd0bcdff2e42c5" },
  "windows-x64": { name: "bun-windows-x64-baseline.zip", size: 81_664_491, sha256: "b6f2774ac46a886adfc51882b1246fb2bc7ea54eda23de045877c09c65990238" },
};

/** From the Hugging Face API at the pinned revision on 2026-12-27. */
const WHISPER_MODEL = {
  name: "ggml-base.bin",
  size: 147_951_465,
  sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin",
};

function megabytes(assets: Array<{ size: number }>): string {
  return `~${Math.round(assets.reduce((sum, a) => sum + a.size, 0) / 1_000_000)} MB`;
}

export interface RuntimeInstallEvent {
  id: RuntimeDepId;
  phase: "checking" | "downloading" | "extracting" | "verifying" | "done" | "error";
  detail?: string;
}

export function getRuntimeBinDir(): string {
  const home = safeHomedir();
  if (process.dataDir) return `${process.dataDir}/runtime/bin`;
  return home ? `${home}/.stoa/runtime/bin` : "/tmp/stoa-runtime/bin";
}

export function getRuntimeModelsDir(): string {
  const home = safeHomedir();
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
    const rawArch = (process.arch || "").toLowerCase();
    arch = rawArch === "arm64" || rawArch === "aarch64" ? "arm64" : "x64";
    const hasWindowsVulkan = async (): Promise<boolean> => {
      const vk = await run("where.exe", ["vulkan-1.dll"], { timeoutMs: 1500 }).catch(() => null);
      return vk?.code === 0;
    };
    try {
      const nv = await run("nvidia-smi", ["-L"], { timeoutMs: 1500 });
      if (nv.code === 0) {
        gpu = "cuda";
      } else {
        gpu = (await hasWindowsVulkan()) ? "vulkan" : "cpu";
      }
    } catch {
      gpu = (await hasWindowsVulkan()) ? "vulkan" : "cpu";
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
        const dri = await run("/bin/sh", ["-c", "test -d /dev/dri"], { timeoutMs: 1500 }).catch(() => null);
        gpu = dri?.code === 0 ? "vulkan" : "cpu";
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

function releasePlan(
  id: RuntimeDepId,
  repo: string,
  release: PinnedRelease,
  binaryName: string,
): RuntimeInstallPlan {
  return {
    id,
    strategy: "github-release",
    downloads: release.assets.map((a) => ({
      ...a,
      url: `https://github.com/${repo}/releases/download/${release.tag}/${a.name}`,
    })),
    binaryName,
    sizeHint: megabytes(release.assets),
  };
}

/** What an installation on macOS says when there is no Homebrew, and only then. */
export const HOMEBREW_MISSING = "Homebrew not found";

function brewInstall(formula: string): string[] {
  const find =
    "BREW=$(command -v brew || ([ -x /opt/homebrew/bin/brew ] && echo /opt/homebrew/bin/brew) || ([ -x /usr/local/bin/brew ] && echo /usr/local/bin/brew))";
  return ["sh", "-c", `${find}; [ -n "$BREW" ] || { echo '${HOMEBREW_MISSING}' >&2; exit 1; }; "$BREW" install ${formula}`];
}

/**
 * Pure cross-platform dependency planner: picks the pinned prebuilt archives
 * or the package-manager fallback for each OS × Arch × GPU target.
 */
export function resolveDepInstallPlan(
  id: RuntimeDepId,
  env: Pick<RuntimeEnvironment, "platform" | "arch" | "gpu">,
): RuntimeInstallPlan {
  const isWin = env.platform === "windows";
  const exe = isWin ? ".exe" : "";

  if (id === "llama-server") {
    const release =
      env.platform === "macos"
        ? LLAMA_RELEASES[`macos-${env.arch}`]
        : LLAMA_RELEASES[`${env.platform}-${env.arch}-${env.gpu}`];
    if (!release) {
      return {
        id,
        strategy: "unavailable",
        reason: `llama.cpp publishes no prebuilt llama-server for ${env.platform} ${env.arch} (${env.gpu}).`,
        binaryName: `llama-server${exe}`,
        sizeHint: "",
      };
    }
    return releasePlan(id, "ggml-org/llama.cpp", release, `llama-server${exe}`);
  }

  if (id === "bun") {
    const asset = BUN_ASSETS[`${env.platform}-${env.arch}`];
    if (!asset) {
      return {
        id,
        strategy: "unavailable",
        reason: `Bun is not published for ${env.platform} ${env.arch}.`,
        binaryName: `bun${exe}`,
        sizeHint: "",
      };
    }
    return releasePlan(id, "oven-sh/bun", { tag: BUN_TAG, assets: [asset] }, `bun${exe}`);
  }

  if (id === "whisper-model") {
    return {
      id,
      strategy: "direct-url",
      downloads: [WHISPER_MODEL],
      binaryName: WHISPER_MODEL.name,
      sizeHint: megabytes([WHISPER_MODEL]),
    };
  }

  if (id === "whisper-cli") {
    const release = WHISPER_RELEASES[`${env.platform}-${env.arch}`];
    if (release) return releasePlan(id, "ggml-org/whisper.cpp", release, `whisper-cli${exe}`);
    if (env.platform !== "macos") {
      return {
        id,
        strategy: "unavailable",
        reason: `whisper.cpp publishes no prebuilt whisper-cli for ${env.platform} ${env.arch}.`,
        binaryName: `whisper-cli${exe}`,
        sizeHint: "",
      };
    }
    return {
      id,
      strategy: "pkg-manager",
      pkgCmd: brewInstall("whisper-cpp"),
      binaryName: "whisper-cli",
      sizeHint: "~12 MB",
    };
  }

  // ffmpeg
  if (env.platform === "macos") {
    return {
      id,
      strategy: "pkg-manager",
      pkgCmd: brewInstall("ffmpeg"),
      binaryName: "ffmpeg",
      sizeHint: "~45 MB",
    };
  }
  if (isWin) {
    return {
      id,
      strategy: "pkg-manager",
      pkgCmd: [
        "powershell.exe",
        "-NoProfile",
        "-Command",
        "winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements --disable-interactivity",
      ],
      binaryName: `ffmpeg${exe}`,
      sizeHint: "~45 MB",
    };
  }
  return {
    id,
    strategy: "unavailable",
    binaryName: "ffmpeg",
    sizeHint: "~45 MB (sudo apt install ffmpeg)",
  };
}

/**
 * Command line for a possibly downloaded binary. The app may only execute the
 * programs `nsh.json` lists by exact path, and it cannot list a path in the data
 * directory, so binaries there start through a listed launcher.
 */
function quotePsSingle(val: string): string {
  return `'${escapePsSingle(val)}'`;
}

export function toSpawnCommand(
  binary: string,
  args: string[],
  runtimeBinDir = getRuntimeBinDir(),
  platform: StoaPlatform = detectPlatform(),
): { cmd: string; args: string[] } {
  if (!binary.startsWith(`${runtimeBinDir}/`)) return { cmd: binary, args };
  if (platform !== "windows") return { cmd: "/usr/bin/env", args: [binary, ...args] };
  const quoted = [binary, ...args].map(quotePsSingle).join(" ");
  return {
    cmd: "powershell.exe",
    args: ["-NoProfile", "-Command", `& ${quoted}; exit $LASTEXITCODE`],
  };
}

/** Directory of the downloaded whisper.cpp build, whose ggml libraries clash with llama.cpp's. */
export function getRuntimeWhisperDir(): string {
  return `${getRuntimeBinDir()}/whisper`;
}

/** Whether `binary` can be probed: the launcher would report a missing file as output. */
export async function isProbeable(binary: string): Promise<boolean> {
  if (!binary.startsWith(`${getRuntimeBinDir()}/`)) return true;
  return await fs.exists(binary).catch(() => false);
}

/** First complete Whisper GGML model in `dirs`; a truncated `ggml-base.bin` is skipped. */
export async function findWhisperModel(
  dirs: string[],
  io: Pick<InstallerIo, "readdir" | "size"> = defaultIo,
): Promise<string | null> {
  for (const dir of dirs) {
    for (const name of await io.readdir(dir)) {
      const lower = name.toLowerCase();
      if (!lower.includes("ggml-") || !lower.endsWith(".bin")) continue;
      const path = `${dir}/${name}`;
      if (lower === WHISPER_MODEL.name && ((await io.size(path)) ?? 0) < WHISPER_MODEL.size) continue;
      return path;
    }
  }
  return null;
}

async function answersProbe(command: { cmd: string; args: string[] }): Promise<boolean> {
  try {
    return (await run(command.cmd, command.args, { timeoutMs: 5000 })).code === 0;
  } catch {
    return false; // not installed
  }
}

async function probeBinary(candidates: string[], probeArgs: string[]): Promise<string | null> {
  for (const c of candidates) {
    if ((await isProbeable(c)) && (await answersProbe(toSpawnCommand(c, probeArgs)))) return c;
  }
  return null;
}

/** The engine paths nsh.json lets the app start; any other path goes through `env`. */
const GRANTED_ENGINE_PATHS = new Set([
  "/Applications/Stoa.app/Contents/Resources/bin/llama-server",
  "/opt/homebrew/bin/llama-server",
  "/usr/local/bin/llama-server",
  "/usr/bin/llama-server",
  "/opt/homebrew/bin/fermion",
  "/usr/local/bin/fermion",
  "/usr/bin/env",
]);

/** How to start an inference server, wherever it is installed. */
export function engineCommand(
  binary: string,
  args: string[],
  platform: StoaPlatform = detectPlatform(),
): { cmd: string; args: string[] } {
  const command = toSpawnCommand(binary, args, getRuntimeBinDir(), platform);
  return platform === "windows"
    ? command
    : toUnixExecCommand(command.cmd, command.args, GRANTED_ENGINE_PATHS);
}

function llamaServerPaths(platform: StoaPlatform): string[] {
  if (platform === "windows") return [`${getRuntimeBinDir()}/llama-server.exe`, "llama-server.exe"];
  const home = safeHomedir();
  return [
    `${getRuntimeBinDir()}/llama-server`,
    "/Applications/Stoa.app/Contents/Resources/bin/llama-server",
    ...(home ? [`${home}/Applications/Stoa.app/Contents/Resources/bin/llama-server`] : []),
    "/opt/homebrew/bin/llama-server",
    "/usr/local/bin/llama-server",
    "/usr/bin/llama-server",
    "llama-server",
  ];
}

interface EngineHost {
  platform: StoaPlatform;
  /** Whether the program starts and tells its version. */
  answers: (binary: string) => Promise<boolean>;
  /** Whether the engine that Stoa downloaded is there, even if it did not answer in time. */
  hasOwnEngine: () => Promise<boolean>;
}

const thisEngineHost = (): EngineHost => ({
  platform: detectPlatform(),
  answers: async (bin) => (await isProbeable(bin)) && (await answersProbe(engineCommand(bin, ["--version"]))),
  hasOwnEngine: () => isProbeable(llamaServerPaths(detectPlatform())[0]),
});

let knownLlamaServer: string | null = null;

/**
 * Looks for llama-server by starting it: the app may not look into folders such as
 * `/opt/homebrew/bin`, so a file there seems to be missing although it runs.
 */
export async function findLlamaServer(host = thisEngineHost()): Promise<string | null> {
  knownLlamaServer = null;
  for (const bin of llamaServerPaths(host.platform)) {
    if (!(await host.answers(bin))) continue;
    knownLlamaServer = bin;
    break;
  }
  return knownLlamaServer;
}

/** The llama-server to start; only one that was found is remembered. */
export async function llamaServerToStart(host = thisEngineHost()): Promise<string> {
  const found = knownLlamaServer ?? (await findLlamaServer(host));
  if (found) return found;
  // The first start of a new program can take longer than the probe waits, e.g. for a virus scan
  if (await host.hasOwnEngine()) return llamaServerPaths(host.platform)[0];
  return host.platform === "windows" ? "llama-server.exe" : "llama-server";
}

/** Has the next start look again, in case the program was removed or replaced. */
export function forgetLlamaServer(): void {
  knownLlamaServer = null;
}

const RUNTIME_DEPS_TTL_MS = 10_000;
let runtimeDepsCache: { at: number; value: RuntimeDepStatus[] } | null = null;
let runtimeDepsInflight: Promise<RuntimeDepStatus[]> | null = null;

/** Clears cached runtime dependency inspection results (call after installing/uninstalling tools). */
export function invalidateRuntimeDependenciesCache(): void {
  runtimeDepsCache = null;
  runtimeDepsInflight = null;
}

export async function inspectRuntimeDependencies(opts?: { force?: boolean }): Promise<RuntimeDepStatus[]> {
  const now = Date.now();
  if (!opts?.force && runtimeDepsCache && now - runtimeDepsCache.at < RUNTIME_DEPS_TTL_MS) {
    return runtimeDepsCache.value;
  }
  if (!opts?.force && runtimeDepsInflight) {
    return runtimeDepsInflight;
  }
  const task = inspectRuntimeDependenciesUncached().then((res) => {
    runtimeDepsCache = { at: Date.now(), value: res };
    return res;
  }).finally(() => {
    if (runtimeDepsInflight === task) runtimeDepsInflight = null;
  });
  runtimeDepsInflight = task;
  return task;
}

async function inspectRuntimeDependenciesUncached(): Promise<RuntimeDepStatus[]> {
  const env = await detectRuntimeEnvironment();
  const binDir = env.runtimeBinDir;
  const isWin = env.platform === "windows";
  const exe = isWin ? ".exe" : "";

  const classify = (hit: string | null): RuntimeDepStatus["source"] => {
    if (!hit) return "none";
    if (hit.startsWith(binDir)) return "runtime";
    if (hit.includes("Stoa.app/Contents/Resources/bin")) return "bundled";
    return "system";
  };

  const [bunHit, llamaHit, ffmpegHit, whisperHit] = await Promise.all([
    findJsRuntime(),
    findLlamaServer(),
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
        `${getRuntimeWhisperDir()}/whisper-cli${exe}`,
        "/opt/homebrew/bin/whisper-cli",
        "/usr/local/bin/whisper-cli",
        "/usr/bin/whisper-cli",
        `whisper-cli${exe}`,
      ],
      ["-h"],
    ),
  ]);

  const home = safeHomedir();
  const whisperModelPath = await findWhisperModel(
    [env.modelsDir, home ? `${home}/.cache/whisper` : ""].filter(Boolean),
  );

  return [
    {
      id: "llama-server",
      installed: Boolean(llamaHit),
      path: llamaHit,
      source: classify(llamaHit),
      sizeHint: resolveDepInstallPlan("llama-server", env).sizeHint,
      optional: false,
    },
    {
      id: "bun",
      installed: Boolean(bunHit),
      path: bunHit,
      source: classify(bunHit),
      sizeHint: resolveDepInstallPlan("bun", env).sizeHint,
      optional: true,
    },
    {
      id: "ffmpeg",
      installed: Boolean(ffmpegHit),
      path: ffmpegHit,
      source: classify(ffmpegHit),
      sizeHint: resolveDepInstallPlan("ffmpeg", env).sizeHint,
      optional: true,
    },
    {
      id: "whisper-cli",
      installed: Boolean(whisperHit),
      path: whisperHit,
      source: classify(whisperHit),
      sizeHint: resolveDepInstallPlan("whisper-cli", env).sizeHint,
      optional: true,
    },
    {
      id: "whisper-model",
      installed: Boolean(whisperModelPath),
      path: whisperModelPath,
      source: whisperModelPath ? "runtime" : "none",
      sizeHint: resolveDepInstallPlan("whisper-model", env).sizeHint,
      optional: true,
    },
  ];
}

/** The host operations an install needs. */
export interface InstallerIo {
  run: (
    cmd: string,
    args: string[],
    options: { timeoutMs: number },
  ) => Promise<{ code?: number | null; stdout: string; stderr: string }>;
  mkdir: (path: string) => Promise<void>;
  /** The file's size, or null when it does not exist. */
  size: (path: string) => Promise<number | null>;
  /** Names in a directory; empty when it does not exist. */
  readdir: (path: string) => Promise<string[]>;
  unlink: (path: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
}

const defaultIo: InstallerIo = {
  run,
  mkdir: (path) => fs.mkdir(path, { recursive: true }),
  size: async (path) => (await fs.stat(path).catch(() => null))?.size ?? null,
  readdir: (path) => fs.readdir(path).catch((): string[] => []),
  unlink: fs.unlink,
  rename: fs.rename,
};

// The CUDA archives are 0.8 GB; a stalled transfer is ended by curl's own speed check.
const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 60_000;
const UNPACK_TIMEOUT_MS = 10 * 60_000;

export async function sha256OfFile(
  path: string,
  platform: StoaPlatform,
  io: Pick<InstallerIo, "run">,
  timeoutMs = UNPACK_TIMEOUT_MS,
): Promise<string> {
  const res =
    platform === "windows"
      ? await io.run(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `(Get-FileHash -Algorithm SHA256 -LiteralPath ${quotePsSingle(path)}).Hash`,
          ],
          { timeoutMs },
        )
      : await io.run(
          "sh",
          [
            "-c",
            'if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else /usr/bin/shasum -a 256 "$1"; fi',
            "sh",
            path,
          ],
          { timeoutMs },
        );
  const digest = res.stdout.match(/\b[0-9a-f]{64}\b/i)?.[0];
  if (res.code !== 0 || !digest) {
    throw new Error(`Could not compute the sha256 of ${path}: ${res.stderr.trim() || `exit ${res.code}`}`);
  }
  return digest.toLowerCase();
}

/**
 * Downloads to `<dest>.part` (resumable) and moves it to `dest` only once its
 * size and sha256 match the pinned values; a mismatching file is deleted.
 */
async function downloadVerified(
  asset: PinnedAsset & { url: string },
  dest: string,
  platform: StoaPlatform,
  io: InstallerIo,
  onVerify: () => void,
): Promise<void> {
  const part = `${dest}.part`;
  const reject = async (why: string): Promise<never> => {
    await io.unlink(part).catch(() => undefined);
    throw new Error(`${asset.name} ${why}. The downloaded file was deleted and nothing was installed.`);
  };

  const already = await io.size(part);
  if (already !== null && already > asset.size) await io.unlink(part);
  if (already !== asset.size) {
    const dl = await io.run(
      "curl",
      [
        "-fsSL",
        "--connect-timeout", "30",
        "--speed-limit", "1024",
        "--speed-time", "60",
        "-C", "-",
        "-o", part,
        asset.url,
      ],
      { timeoutMs: DOWNLOAD_TIMEOUT_MS },
    );
    if (dl.code !== 0) throw new Error(dl.stderr.trim() || `Download failed (${dl.code})`);
  }

  onVerify();
  const size = await io.size(part);
  if (size !== asset.size) await reject(`has ${size ?? 0} bytes instead of ${asset.size}`);
  const digest = await sha256OfFile(part, platform, io);
  if (digest !== asset.sha256) {
    await reject(`failed its checksum (expected sha256 ${asset.sha256}, got ${digest})`);
  }
  await io.rename(part, dest);
}

async function extractArchive(
  archivePath: string,
  destDir: string,
  platform: StoaPlatform,
  io: InstallerIo,
): Promise<void> {
  let res: Awaited<ReturnType<InstallerIo["run"]>>;
  if (platform === "windows") {
    const q = quotePsSingle;
    // Unpack aside: the archives nest differently, and the target may hold other builds.
    const staging = `${destDir}/.unpack`;
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `if (Test-Path -LiteralPath ${q(staging)}) { Remove-Item -Recurse -Force -LiteralPath ${q(staging)} }`,
      `Expand-Archive -Force -LiteralPath ${q(archivePath)} -DestinationPath ${q(staging)}`,
      `Get-ChildItem -LiteralPath ${q(staging)} -Recurse -File -Include '*.exe','*.dll' | ForEach-Object { Move-Item -Force -LiteralPath $_.FullName -Destination ${q(destDir)} }`,
      `Remove-Item -Recurse -Force -LiteralPath ${q(staging)}`,
    ].join("; ");
    res = await io.run("powershell.exe", ["-NoProfile", "-Command", script], {
      timeoutMs: UNPACK_TIMEOUT_MS,
    });
  } else if (archivePath.endsWith(".zip")) {
    // GNU tar cannot read zip files
    try {
      res = await io.run("unzip", ["-o", "-j", archivePath, "-d", destDir], {
        timeoutMs: UNPACK_TIMEOUT_MS,
      });
    } catch {
      throw new Error("The program unzip is needed to unpack this download. Install unzip, then try again.");
    }
  } else {
    res = await io.run("tar", ["-xzf", archivePath, "-C", destDir, "--strip-components=1"], {
      timeoutMs: UNPACK_TIMEOUT_MS,
    });
  }
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Archive extraction failed (exit ${res.code})`);
  }
}

async function installSingleDependency(
  id: RuntimeDepId,
  env: RuntimeEnvironment,
  io: InstallerIo,
  onEvent?: (ev: RuntimeInstallEvent) => void,
): Promise<void> {
  const plan = resolveDepInstallPlan(id, env);
  if (plan.strategy === "unavailable") {
    throw new Error(plan.reason ?? `${id} cannot be installed automatically on this device.`);
  }

  if (plan.strategy === "direct-url" || plan.strategy === "github-release") {
    const isArchive = plan.strategy === "github-release";
    const destDir = !isArchive
      ? env.modelsDir
      : id === "whisper-cli"
        ? `${env.runtimeBinDir}/whisper`
        : env.runtimeBinDir;
    await io.mkdir(destDir);

    const files: string[] = [];
    for (const asset of plan.downloads ?? []) {
      const dest = `${destDir}/${asset.name}`;
      onEvent?.({ id, phase: "downloading", detail: `${asset.name} (${megabytes([asset])})` });
      await downloadVerified(asset, dest, env.platform, io, () =>
        onEvent?.({ id, phase: "verifying", detail: asset.name }),
      );
      files.push(dest);
    }

    const target = `${destDir}/${plan.binaryName}`;
    if (isArchive) {
      onEvent?.({ id, phase: "extracting", detail: plan.binaryName });
      try {
        for (const file of files) {
          await extractArchive(file, destDir, env.platform, io);
        }
      } finally {
        for (const file of files) {
          await io.unlink(file).catch(() => undefined);
        }
      }
      if ((await io.size(target)) === null) {
        throw new Error(`Extracted archive did not contain expected binary: ${plan.binaryName}`);
      }
      if (env.platform === "macos") {
        await io
          .run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", destDir], { timeoutMs: 5000 })
          .catch(() => undefined);
      }
      if (env.platform !== "windows") {
        await io.run("/bin/chmod", ["755", target], { timeoutMs: 3000 }).catch(() => undefined);
      }
    }
    onEvent?.({ id, phase: "done", detail: target });
    return;
  }

  if (plan.strategy === "pkg-manager" && plan.pkgCmd && plan.pkgCmd.length > 0) {
    onEvent?.({ id, phase: "downloading", detail: plan.pkgCmd.join(" ") });
    const [cmd, ...args] = plan.pkgCmd;
    const res = await io.run(cmd, args, { timeoutMs: 300_000 });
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
  host?: { env: RuntimeEnvironment; io: InstallerIo },
): Promise<{ installed: RuntimeDepId[]; failed: Array<{ id: RuntimeDepId; error: string }> }> {
  const env = host?.env ?? (await detectRuntimeEnvironment());
  const installed: RuntimeDepId[] = [];
  const failed: Array<{ id: RuntimeDepId; error: string }> = [];

  for (const id of ids) {
    try {
      await installSingleDependency(id, env, host?.io ?? defaultIo, onEvent);
      if (id === "llama-server") forgetLlamaServer();
      installed.push(id);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      onEvent?.({ id, phase: "error", detail: error });
      failed.push({ id, error });
    }
  }
  return { installed, failed };
}
