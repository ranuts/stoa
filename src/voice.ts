import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, run, spawn } from "process";
import { detectPlatform } from "./platform";
export {
  cleanTextForSpeech,
  detectSpeechLanguage,
  isSpeaking,
  speakText,
  splitSpeechSentences,
  stopSpeaking,
  type SpeechLang,
} from "./voice-tts";
import type { SpeechLang } from "./voice-tts";

function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

function splitLines(text: string): string[] {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
}

export type SttBackendKind = "whisper-local" | "cloud-whisper" | "macos-dictation" | "unavailable";

export interface VoiceRecordingHandle {
  wavPath: string;
  stop: () => Promise<string | null>;
  cancel: () => Promise<void>;
}

export interface CliDependencyStatus {
  node: boolean;
  npx: boolean;
  gh: boolean;
  recorder: string | null;
  whisperCli: string | null;
}

export interface SttBackendResolution {
  kind: SttBackendKind;
  recorder?: string;
  whisperCli?: string;
  whisperModel?: string;
  cloudUrl?: string;
  cloudKey?: string;
  needsWhisperModelDownload?: boolean;
}

let activeRecorder: ChildProcess | null = null;
let warmWhisperServer: ChildProcess | null = null;
let warmWhisperModelPath: string | null = null;
let warmWhisperReady = false;
let warmWhisperStarting: Promise<boolean> | null = null;
let warmWhisperIdleTimer: ReturnType<typeof setTimeout> | null = null;
const WHISPER_SERVER_PORT = 8178;
const WHISPER_IDLE_MS = 5 * 60_000;

const BINARY_PROBE_TTL_MS = 60_000;
const binaryProbeCache = new Map<string, { value: string | null; expiresAt: number }>();

export function clearVoiceBinaryCache(): void {
  binaryProbeCache.clear();
}

async function findFirstExisting(
  candidates: string[],
  probeArgs: string[] = ["--version"],
): Promise<string | null> {
  const cacheKey = `${candidates.join("|")}::${probeArgs.join(" ")}`;
  const cached = binaryProbeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  for (const c of candidates) {
    try {
      const res = await run(c, probeArgs, { timeoutMs: 1500 });
      if (res.code === 0 || (res.stdout + res.stderr).trim().length > 0) {
        binaryProbeCache.set(cacheKey, { value: c, expiresAt: Date.now() + BINARY_PROBE_TTL_MS });
        return c;
      }
    } catch {
      // binary not installed or not executable
    }
  }
  binaryProbeCache.set(cacheKey, { value: null, expiresAt: Date.now() + BINARY_PROBE_TTL_MS });
  return null;
}

async function findSttBinaries(): Promise<{ recorder: string | null; whisperCli: string | null }> {
  const runtimeBinDir = process.dataDir ? `${process.dataDir}/runtime/bin` : "";
  const exe = detectPlatform() === "windows" ? ".exe" : "";
  const [recorder, whisperCli] = await Promise.all([
    findFirstExisting(
      [
        ...(runtimeBinDir ? [`${runtimeBinDir}/ffmpeg${exe}`] : []),
        "/opt/homebrew/bin/rec",
        "/usr/local/bin/rec",
        "/opt/homebrew/bin/sox",
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
        `ffmpeg${exe}`,
      ],
      ["-version"],
    ),
    findFirstExisting(
      [
        ...(runtimeBinDir ? [`${runtimeBinDir}/whisper-cli${exe}`] : []),
        "/opt/homebrew/bin/whisper-cli",
        "/usr/local/bin/whisper-cli",
        "/usr/bin/whisper-cli",
        `whisper-cli${exe}`,
      ],
      ["-h"],
    ),
  ]);
  return { recorder, whisperCli };
}

export async function checkExternalCliDependencies(): Promise<CliDependencyStatus> {
  const [nodeBin, npxBin, ghBin, stt] = await Promise.all([
    findFirstExisting(["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "node"]),
    findFirstExisting(["/opt/homebrew/bin/npx", "/usr/local/bin/npx", "/usr/bin/npx", "npx"]),
    findFirstExisting(["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "gh"]),
    findSttBinaries(),
  ]);
  return {
    node: Boolean(nodeBin),
    npx: Boolean(npxBin),
    gh: Boolean(ghBin),
    recorder: stt.recorder,
    whisperCli: stt.whisperCli,
  };
}

export async function findLocalWhisperModel(): Promise<string | null> {
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return process.env.HOME ?? "";
    }
  })();
  const dirs = [
    process.dataDir ? `${process.dataDir}/models` : "",
    home ? `${home}/.cache/whisper` : "",
    home ? `${home}/Library/Application Support/Stoa/models` : "",
  ].filter(Boolean);
  for (const dir of dirs) {
    try {
      const entries = await fs.readdir(dir);
      const hit = entries.find(
        (n) => n.toLowerCase().includes("ggml-") && n.toLowerCase().endsWith(".bin"),
      );
      if (hit) return `${dir}/${hit}`;
    } catch {
      // skip missing dir
    }
  }
  return null;
}

/**
 * Downloads the compact 99-language `ggml-base.bin` (~142 MB) Whisper model
 * into Stoa's local models directory with HTTP Range resume (`curl -C -`).
 */
export async function downloadWhisperBaseModel(): Promise<string> {
  const dir = process.dataDir ? `${process.dataDir}/models` : `${os.homedir()}/.cache/whisper`;
  await fs.mkdir(dir, { recursive: true });
  const dest = `${dir}/ggml-base.bin`;
  const partDest = `${dest}.part`;
  const url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin";
  const res = await run("curl", ["-fSL", "-C", "-", "-o", partDest, url], { timeoutMs: 300_000 });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `curl exit ${res.code}`);
  }
  await fs.rename(partDest, dest);
  return dest;
}

/**
 * Pre-flight resolution of the best available STT backend BEFORE starting a
 * recording so the user never speaks for 10 seconds only to hit an error.
 */
export async function resolveBestSttBackend(cloud?: {
  baseUrl?: string;
  apiKey?: string;
}): Promise<SttBackendResolution> {
  const deps = await findSttBinaries();
  const model = deps.whisperCli ? await findLocalWhisperModel() : null;

  if (deps.recorder && deps.whisperCli && model) {
    return {
      kind: "whisper-local",
      recorder: deps.recorder,
      whisperCli: deps.whisperCli,
      whisperModel: model,
    };
  }

  const cloudUrl = trimTrailingSlashes(cloud?.baseUrl?.trim() ?? "");
  const cloudKey = cloud?.apiKey?.trim() ?? "";
  const supportsCloudWhisper =
    Boolean(deps.recorder) &&
    Boolean(cloudUrl) &&
    Boolean(cloudKey) &&
    !cloudUrl.includes("anthropic.com") &&
    !cloudUrl.includes("deepseek.com");
  if (supportsCloudWhisper) {
    return {
      kind: "cloud-whisper",
      recorder: deps.recorder!,
      cloudUrl,
      cloudKey,
    };
  }

  if (detectPlatform() === "macos") {
    return {
      kind: "macos-dictation",
      recorder: deps.recorder ?? undefined,
      whisperCli: deps.whisperCli ?? undefined,
      needsWhisperModelDownload: Boolean(deps.whisperCli && !model),
    };
  }

  return {
    kind: "unavailable",
    needsWhisperModelDownload: Boolean(deps.whisperCli && !model),
  };
}

/**
 * Triggers macOS's built-in on-device Apple Neural Engine Dictation directly
 * into the currently focused Stoa input (zero install, real-time multilingual).
 */
export async function triggerMacOsNativeDictation(): Promise<boolean> {
  if (detectPlatform() !== "macos") return false;
  try {
    const res = await run(
      "/usr/bin/osascript",
      [
        "-e",
        'tell application "System Events" to click menu item "Start Dictation…" of menu "Edit" of menu bar 1 of (first process whose frontmost is true)',
      ],
      { timeoutMs: 2500 },
    );
    if (res.code === 0) return true;
    // Fallback for Chinese macOS menu title ("开始听写…")
    const resZh = await run(
      "/usr/bin/osascript",
      [
        "-e",
        'tell application "System Events" to click menu item "开始听写…" of menu "编辑" of menu bar 1 of (first process whose frontmost is true)',
      ],
      { timeoutMs: 2500 },
    );
    return resZh.code === 0;
  } catch {
    return false;
  }
}

export function buildRecorderArgs(
  recorderBin: string,
  wavPath: string,
  platform = detectPlatform(),
): string[] {
  const base = (recorderBin.split(/[/\\]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase();
  if (base === "rec") {
    return ["-q", "-r", "16000", "-c", "1", "-b", "16", wavPath];
  }
  if (base === "sox") {
    return ["-q", "-d", "-r", "16000", "-c", "1", "-b", "16", wavPath];
  }
  if (platform === "macos") {
    return ["-y", "-f", "avfoundation", "-i", ":0", "-ar", "16000", "-ac", "1", wavPath];
  }
  if (platform === "windows") {
    return ["-y", "-f", "dshow", "-i", "audio=Microphone", "-ar", "16000", "-ac", "1", wavPath];
  }
  return ["-y", "-f", "alsa", "-i", "default", "-ar", "16000", "-ac", "1", wavPath];
}

export function stopVoiceRecording(): void {
  if (!activeRecorder) return;
  const proc = activeRecorder;
  activeRecorder = null;
  try {
    proc.kill();
  } catch {
    // ignore
  }
}

export async function startVoiceRecording(recorderBin?: string): Promise<VoiceRecordingHandle> {
  const rec = recorderBin ?? (await findSttBinaries()).recorder;
  if (!rec) {
    throw new Error("Voice recording requires `sox` or `ffmpeg`.");
  }
  // Never leak a prior recorder process if called concurrently
  stopVoiceRecording();
  const dir = process.dataDir ? `${process.dataDir}/voice` : "/tmp/stoa-voice";
  await fs.mkdir(dir, { recursive: true });
  const wavPath = `${dir}/input-${Date.now().toString(36)}.wav`;
  const args = buildRecorderArgs(rec, wavPath);
  const child = spawn(rec, args, { lines: true });
  activeRecorder = child;

  let exited = false;
  let exitResolver: (() => void) | null = null;
  child.on("exit", () => {
    exited = true;
    if (activeRecorder === child) activeRecorder = null;
    exitResolver?.();
  });

  const stopInternal = (removeFile: boolean) =>
    new Promise<string | null>((resolve) => {
      const finish = async () => {
        if (removeFile) {
          await fs.unlink(wavPath).catch(() => undefined);
          resolve(null);
          return;
        }
        const exists = await fs.exists(wavPath).catch(() => false);
        resolve(exists ? wavPath : null);
      };

      if (exited || !activeRecorder) {
        activeRecorder = null;
        void finish();
        return;
      }

      const proc = activeRecorder;
      activeRecorder = null;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(fallbackTimer);
        void finish();
      };
      const fallbackTimer = setTimeout(() => {
        try { proc.kill(); } catch { /* ignore */ }
        done();
      }, 2000);
      exitResolver = done;

      try {
        proc.kill();
      } catch {
        done();
      }
    });

  return {
    wavPath,
    stop: () => stopInternal(false),
    cancel: async () => {
      await stopInternal(true);
    },
  };
}

/**
 * Cleans up orphaned temp voice recordings / TTS files older than maxAgeMs.
 */
export async function cleanupOldVoiceFiles(maxAgeMs = 24 * 60 * 60_000): Promise<void> {
  const dir = process.dataDir ? `${process.dataDir}/voice` : "/tmp/stoa-voice";
  try {
    const entries = await fs.readdir(dir);
    const cutoff = Date.now() - maxAgeMs;
    for (const name of entries) {
      if (!name.startsWith("input-") && !name.startsWith("tts-")) continue;
      const full = `${dir}/${name}`;
      const st = await fs.stat(full).catch(() => null);
      if (st && st.mtimeMs < cutoff) {
        await fs.unlink(full).catch(() => undefined);
      }
    }
  } catch {
    // voice dir does not exist yet
  }
}

export function isVoiceRecording(): boolean {
  return activeRecorder !== null;
}

export function stopWarmWhisperServer(preserveStarting = false): void {
  if (warmWhisperIdleTimer) {
    clearTimeout(warmWhisperIdleTimer);
    warmWhisperIdleTimer = null;
  }
  warmWhisperReady = false;
  if (!preserveStarting) {
    warmWhisperStarting = null;
  }
  if (!warmWhisperServer) return;
  const proc = warmWhisperServer;
  warmWhisperServer = null;
  if (!preserveStarting) {
    warmWhisperModelPath = null;
  }
  try {
    proc.kill();
  } catch {
    // ignore
  }
}

function touchWarmWhisperIdleTimer(): void {
  if (warmWhisperIdleTimer) clearTimeout(warmWhisperIdleTimer);
  warmWhisperIdleTimer = setTimeout(() => {
    stopWarmWhisperServer();
  }, WHISPER_IDLE_MS);
}

/**
 * Starts (or reuses) a warm local `whisper-server` daemon so `ggml-*.bin`
 * stays hot in Metal/RAM across dictations, cutting transcription latency
 * from ~1.5s cold start down to ~150-250ms.
 */
export async function ensureWarmWhisperServer(modelPath: string): Promise<boolean> {
  if (warmWhisperServer && warmWhisperReady && warmWhisperModelPath === modelPath) {
    touchWarmWhisperIdleTimer();
    return true;
  }
  if (warmWhisperStarting && warmWhisperModelPath === modelPath) {
    return warmWhisperStarting;
  }

  let startPromise: Promise<boolean> | null = null;
  startPromise = (async (): Promise<boolean> => {
    const isWin = detectPlatform() === "windows";
    const exe = isWin ? ".exe" : "";
    const runtimeWhisper = process.dataDir
      ? `${process.dataDir}/runtime/bin/whisper-server${exe}`
      : "";
    const serverBin = await findFirstExisting(
      [
        ...(runtimeWhisper ? [runtimeWhisper] : []),
        "/opt/homebrew/bin/whisper-server",
        "/usr/local/bin/whisper-server",
        "/usr/bin/whisper-server",
        `whisper-server${exe}`,
      ],
      ["--help"],
    );
    if (!serverBin) return false;

    stopWarmWhisperServer(true);
    try {
      const child = spawn(
        serverBin,
        [
          "-m",
          modelPath,
          "-l",
          "auto",
          "--host",
          "127.0.0.1",
          "--port",
          String(WHISPER_SERVER_PORT),
        ],
        { lines: true },
      );
      warmWhisperServer = child;
      warmWhisperModelPath = modelPath;
      warmWhisperReady = false;
      child.on("stdout", () => {});
      child.on("stderr", () => {});
      child.on("exit", () => {
        if (warmWhisperServer === child) {
          warmWhisperServer = null;
          warmWhisperModelPath = null;
          warmWhisperReady = false;
        }
      });
      touchWarmWhisperIdleTimer();

      // Wait briefly until HTTP endpoint responds (usually ~400-800ms on Apple Metal)
      for (let i = 0; i < 16; i++) {
        await new Promise((r) => setTimeout(r, 120));
        if (warmWhisperServer !== child) return false;
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 600);
          const res = await fetch(`http://127.0.0.1:${WHISPER_SERVER_PORT}/`, {
            signal: ctrl.signal,
          }).finally(() => clearTimeout(t));
          if (res.status > 0) {
            warmWhisperReady = true;
            return true;
          }
        } catch {
          // still booting
        }
      }
      // Readiness timed out — kill orphaned whisper-server process
      if (warmWhisperServer === child) {
        stopWarmWhisperServer();
      } else {
        try { child.kill(); } catch { /* ignore */ }
      }
      return false;
    } catch {
      return false;
    } finally {
      if (warmWhisperStarting === startPromise) {
        warmWhisperStarting = null;
      }
    }
  })();

  warmWhisperModelPath = modelPath;
  warmWhisperStarting = startPromise;
  return startPromise;
}

export async function transcribeAudioFile(
  wavPath: string,
  opts?: { language?: SpeechLang; backend?: SttBackendResolution },
): Promise<string> {
  const lang = opts?.language ?? "auto";
  const backend = opts?.backend;

  if (backend?.kind === "cloud-whisper" && backend.cloudUrl && backend.cloudKey) {
    const endpoint = backend.cloudUrl.endsWith("/v1")
      ? `${backend.cloudUrl}/audio/transcriptions`
      : `${backend.cloudUrl}/v1/audio/transcriptions`;
    const model = backend.cloudUrl.includes("groq.com")
      ? "whisper-large-v3-turbo"
      : "whisper-1";
    // Pass Authorization header via curl stdin (`-K -`) so the API key never appears in `ps` args
    const escapedKey = backend.cloudKey.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\r", "").replaceAll("\n", "");
    const curlArgs = [
      "-sS",
      "-K",
      "-",
      "-X",
      "POST",
      endpoint,
      "-F",
      `file=@${wavPath}`,
      "-F",
      `model=${model}`,
      ...(lang !== "auto" ? ["-F", `language=${lang}`] : []),
    ];
    const res = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
      try {
        let stdout = "";
        let stderr = "";
        const child = spawn("curl", curlArgs, { stdin: "pipe", timeoutMs: 30_000 });
        child.on("stdout", (chunk) => { stdout += String(chunk); });
        child.on("stderr", (chunk) => { stderr += String(chunk); });
        child.on("exit", (info) => resolve({ code: info.code ?? -1, stdout, stderr }));
        child.write(`header = "Authorization: Bearer ${escapedKey}"\n`);
        child.end();
      } catch (err) {
        reject(err);
      }
    });
    if (res.code !== 0) throw new Error(res.stderr.trim() || `curl exit ${res.code}`);
    const parsed = JSON.parse(res.stdout) as { text?: string; error?: { message?: string } };
    if (parsed.error?.message) throw new Error(parsed.error.message);
    return (parsed.text ?? "").trim();
  }

  const modelPath = backend?.whisperModel ?? (await findLocalWhisperModel());

  // Fast path: warm resident whisper-server (~150-250ms, zero cold model load)
  if (modelPath && ((warmWhisperServer && warmWhisperReady) || (await ensureWarmWhisperServer(modelPath)))) {
    try {
      touchWarmWhisperIdleTimer();
      const res = await run(
        "curl",
        [
          "-sS",
          "-X",
          "POST",
          `http://127.0.0.1:${WHISPER_SERVER_PORT}/inference`,
          "-F",
          `file=@${wavPath}`,
          "-F",
          "response_format=json",
          "-F",
          `language=${lang}`,
          "-F",
          "translate=false",
          ...(lang === "zh" ? ["-F", "prompt=以下是简体中文普通话。"] : []),
        ],
        { timeoutMs: 25_000 },
      );
      if (res.code === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout) as { text?: string };
        if (typeof parsed.text === "string" && parsed.text.trim()) {
          return parsed.text.trim();
        }
      }
    } catch {
      // fall back to whisper-cli
    }
  }

  const whisperCli = backend?.whisperCli ?? (await checkExternalCliDependencies()).whisperCli;
  if (!whisperCli) {
    throw new Error("Offline transcription requires `whisper-cpp` (`brew install whisper-cpp`).");
  }
  if (!modelPath) {
    throw new Error("No Whisper GGML model (`ggml-*.bin`) found.");
  }

  const out = await new Promise<string>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(
      whisperCli,
      ["-m", modelPath, "-f", wavPath, "-l", lang, "--no-timestamps"],
      { lines: true },
    );
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error("whisper-cli timed out after 60s"));
    }, 60_000);
    child.on("stdout", (line) => {
      stdout += `${line}\n`;
    });
    child.on("stderr", (line) => {
      stderr += `${line}\n`;
    });
    child.on("exit", (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if ((res.code ?? 0) !== 0 && !stdout.trim()) {
        reject(new Error(stderr.trim() || `whisper-cli exit ${res.code}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
  return splitLines(out)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ");
}
