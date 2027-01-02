import * as fs from "fs/promises";
import process, { type ChildProcess, run, spawn } from "process";
import { versionedApiBase } from "./inference/client";
import { detectCloudProvider, resolveProviderCapabilities } from "./inference/cloud-presets";
import { detectPlatform, safeHomedir } from "./platform";
import {
  findWhisperModel,
  getRuntimeBinDir,
  getRuntimeWhisperDir,
  isProbeable,
  toSpawnCommand,
} from "./runtime-installer";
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
const NEGATIVE_PROBE_TTL_MS = 8_000;
const binaryProbeCache = new Map<string, { value: string | null; expiresAt: number }>();

/** Clears cached binary probe results (call after runtime dependencies are installed). */
export function invalidateVoiceBinaryCache(): void {
  binaryProbeCache.clear();
}

async function findFirstExisting(
  candidates: string[],
  probeArgs: string[] = ["--version"],
  timeoutMs = 1500,
): Promise<string | null> {
  const cacheKey = `${candidates.join("|")}::${probeArgs.join(" ")}`;
  const cached = binaryProbeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  for (const c of candidates) {
    try {
      if (!(await isProbeable(c))) continue;
      const command = toSpawnCommand(c, probeArgs);
      const res = await run(command.cmd, command.args, { timeoutMs });
      if (res.code === 0) {
        binaryProbeCache.set(cacheKey, { value: c, expiresAt: Date.now() + BINARY_PROBE_TTL_MS });
        return c;
      }
    } catch {
      // binary not installed or not executable
    }
  }
  binaryProbeCache.set(cacheKey, { value: null, expiresAt: Date.now() + NEGATIVE_PROBE_TTL_MS });
  return null;
}

async function findSttBinaries(): Promise<{ recorder: string | null; whisperCli: string | null }> {
  const exe = detectPlatform() === "windows" ? ".exe" : "";
  const [recorder, whisperCli] = await Promise.all([
    findFirstExisting(
      [
        `${getRuntimeBinDir()}/ffmpeg${exe}`,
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
        `${getRuntimeWhisperDir()}/whisper-cli${exe}`,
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
  const home = safeHomedir();
  const dirs = [
    process.dataDir ? `${process.dataDir}/models` : "",
    home ? `${home}/.cache/whisper` : "",
    home ? `${home}/Library/Application Support/Stoa/models` : "",
  ].filter(Boolean);
  return await findWhisperModel(dirs);
}

/** Whether a service turns speech into text; an address Stoa does not know may, so it is asked. */
export function offersCloudSpeech(baseUrl: string, customUrls?: Record<string, string>): boolean {
  const preset = detectCloudProvider(baseUrl, customUrls);
  return !preset || preset.isCustom === true || resolveProviderCapabilities(baseUrl, { customUrls }).stt !== undefined;
}

/**
 * Pre-flight resolution of the best available STT backend BEFORE starting a
 * recording so the user never speaks for 10 seconds only to hit an error.
 */
export async function resolveBestSttBackend(cloud?: {
  baseUrl?: string;
  apiKey?: string;
  customUrls?: Record<string, string>;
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
    offersCloudSpeech(cloudUrl, cloud?.customUrls);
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
  windowsAudioDevice = "Microphone",
): string[] {
  const base = (recorderBin.split(/[/\\]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase();
  if (base === "rec") {
    return ["-q", "-r", "16000", "-c", "1", "-b", "16", wavPath];
  }
  if (base === "sox") {
    return ["-q", "-d", "-r", "16000", "-c", "1", "-b", "16", wavPath];
  }
  if (platform === "macos") {
    return ["-y", "-f", "avfoundation", "-i", ":default", "-ar", "16000", "-ac", "1", wavPath];
  }
  if (platform === "windows") {
    return ["-y", "-f", "dshow", "-i", `audio=${windowsAudioDevice}`, "-ar", "16000", "-ac", "1", wavPath];
  }
  return ["-y", "-f", "alsa", "-i", "default", "-ar", "16000", "-ac", "1", wavPath];
}

let cachedWinDshow: { bin: string; device: string; at: number } | null = null;
const WIN_DSHOW_CACHE_TTL_MS = 5 * 60_000;

async function probeWindowsDshowAudioDevice(recorderBin: string): Promise<string> {
  if (
    cachedWinDshow &&
    cachedWinDshow.bin === recorderBin &&
    Date.now() - cachedWinDshow.at < WIN_DSHOW_CACHE_TTL_MS
  ) {
    return cachedWinDshow.device;
  }
  try {
    const command = toSpawnCommand(recorderBin, ["-list_devices", "true", "-f", "dshow", "-i", "dummy"]);
    const res = await run(command.cmd, command.args, { timeoutMs: 2500 });
    const text = `${res.stderr}\n${res.stdout}`;
    for (const line of splitLines(text)) {
      const m = /"([^"]+)"\s*\(audio\)/i.exec(line);
      if (m?.[1]?.trim()) {
        const device = m[1].trim();
        cachedWinDshow = { bin: recorderBin, device, at: Date.now() };
        return device;
      }
    }
  } catch {
    // fallback to default Microphone name
  }
  return "Microphone";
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

/** A recorder that may not use the microphone ends at once and may leave little more than a file header. */
const MIN_WAV_BYTES = 4096;

export async function startVoiceRecording(
  recorderBin?: string,
  onEarlyExit?: (stderr: string) => void,
): Promise<VoiceRecordingHandle> {
  const rec = recorderBin ?? (await findSttBinaries()).recorder;
  if (!rec) {
    throw new Error("Voice recording requires `sox` or `ffmpeg`.");
  }
  // Never leak a prior recorder process if called concurrently
  stopVoiceRecording();
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  const randHex = Array.from(rand, (b) => b.toString(16).padStart(2, "0")).join("");
  const dir = process.dataDir ? `${process.dataDir}/voice` : `/tmp/stoa-voice-${randHex}`;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const wavPath = `${dir}/input-${randHex}.wav`;
  const baseName = (rec.split(/[/\\]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase();
  const isFfmpeg = baseName === "ffmpeg";
  const winAudio =
    detectPlatform() === "windows" && isFfmpeg
      ? await probeWindowsDshowAudioDevice(rec)
      : "Microphone";
  const args = buildRecorderArgs(rec, wavPath, detectPlatform(), winAudio);
  const command = toSpawnCommand(rec, args);
  const child = spawn(command.cmd, command.args, isFfmpeg ? { lines: true, stdin: "pipe" } : { lines: true });
  activeRecorder = child;

  let exited = false;
  let stoppedByCaller = false;
  let stderrTail = "";
  let exitResolver: (() => void) | null = null;
  child.on("stderr", (chunk) => {
    stderrTail = `${stderrTail}${String(chunk)}`.slice(-400);
  });
  child.on("exit", (info) => {
    exited = true;
    if (activeRecorder === child) activeRecorder = null;
    exitResolver?.();
    if (!stoppedByCaller && onEarlyExit) {
      const reason = stderrTail.trim() || `recorder exited (${info.code ?? -1})`;
      onEarlyExit(reason);
    }
  });

  let stopPromise: Promise<string | null> | null = null;
  let shouldRemoveOnFinish = false;

  const stopInternal = (removeFile: boolean): Promise<string | null> => {
    stoppedByCaller = true;
    if (removeFile) shouldRemoveOnFinish = true;
    if (stopPromise) {
      return removeFile
        ? stopPromise.then(async () => {
            await fs.unlink(wavPath).catch(() => undefined);
            return null;
          })
        : stopPromise;
    }
    const endedEarly = exited;
    stopPromise = new Promise<string | null>((resolve) => {
      const finish = async () => {
        if (shouldRemoveOnFinish) {
          await fs.unlink(wavPath).catch(() => undefined);
          resolve(null);
          return;
        }
        const bytes = (await fs.stat(wavPath).catch(() => null))?.size ?? 0;
        const hasAudio = endedEarly ? bytes > MIN_WAV_BYTES : bytes > 0;
        if (!hasAudio) await fs.unlink(wavPath).catch(() => undefined);
        resolve(hasAudio ? wavPath : null);
      };

      // Always act on THIS recording's own child process so a late stop/cancel never kills a newer recording
      if (activeRecorder === child) activeRecorder = null;
      if (exited) {
        void finish();
        return;
      }

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(fallbackTimer);
        void finish();
      };
      const fallbackTimer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        done();
      }, 2000);
      exitResolver = done;

      try {
        if (isFfmpeg && !shouldRemoveOnFinish) {
          // Send `q` on stdin so ffmpeg finalizes the WAV RIFF header before exiting (especially on Windows)
          child.write("q\n");
          child.end();
        } else {
          child.kill();
        }
      } catch {
        try { child.kill(); } catch { done(); }
      }
    });
    return stopPromise;
  };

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

let warmWhisperGen = 0;

export function stopWarmWhisperServer(preserveStarting = false): void {
  if (!preserveStarting) {
    warmWhisperGen++;
  }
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

  const myGen = ++warmWhisperGen;
  let startPromise: Promise<boolean> | null = null;
  startPromise = (async (): Promise<boolean> => {
    try {
      const isWin = detectPlatform() === "windows";
      const exe = isWin ? ".exe" : "";
      const serverBin = await findFirstExisting(
        [
          `${getRuntimeWhisperDir()}/whisper-server${exe}`,
          "/opt/homebrew/bin/whisper-server",
          "/usr/local/bin/whisper-server",
          "/usr/bin/whisper-server",
          `whisper-server${exe}`,
        ],
        ["--help"],
        // First cold probe on macOS compiles Metal shaders, which can exceed 1.5s under load.
        4500,
      );
      if (!serverBin || myGen !== warmWhisperGen) return false;

      stopWarmWhisperServer(true);
      // Refuse warm server if an unrelated local service already occupies WHISPER_SERVER_PORT
      const portOccupied = await fetch(`http://127.0.0.1:${WHISPER_SERVER_PORT}/health`, {
        signal: AbortSignal.timeout(300),
      }).then(
        () => true,
        () => false,
      );
      if (portOccupied || myGen !== warmWhisperGen) return false;

      const command = toSpawnCommand(serverBin, [
        "-m",
        modelPath,
        "-l",
        "auto",
        "-nt",
        "-sns",
        "-t",
        "6",
        "--host",
        "127.0.0.1",
        "--port",
        String(WHISPER_SERVER_PORT),
      ]);
      const child = spawn(command.cmd, command.args, { lines: true });
      if (myGen !== warmWhisperGen) {
        try { child.kill(); } catch { /* ignore */ }
        return false;
      }
      warmWhisperServer = child;
      warmWhisperModelPath = modelPath;
      warmWhisperReady = false;
      let childExited = false;
      child.on("stdout", () => {});
      child.on("stderr", () => {});
      child.on("exit", () => {
        childExited = true;
        if (warmWhisperServer === child) {
          warmWhisperServer = null;
          warmWhisperModelPath = null;
          warmWhisperReady = false;
        }
      });
      touchWarmWhisperIdleTimer();

      // Wait until HTTP endpoint responds (fast ~400ms on Apple Metal, up to ~12s for large-v3-turbo on CPU)
      const deadline = Date.now() + 12_000;
      let pollMs = 80;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        pollMs = Math.min(250, Math.round(pollMs * 1.35));
        if (childExited || warmWhisperServer !== child) return false;
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 600);
          const res = await fetch(`http://127.0.0.1:${WHISPER_SERVER_PORT}/health`, {
            signal: ctrl.signal,
          }).finally(() => clearTimeout(t));
          if (!childExited && warmWhisperServer === child && res.ok) {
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
      if (!warmWhisperServer && warmWhisperModelPath === modelPath) {
        warmWhisperModelPath = null;
      }
    }
  })();

  warmWhisperModelPath = modelPath;
  warmWhisperStarting = startPromise;
  return startPromise;
}

/** What was said. For silence whisper writes only what it heard instead, such as `[BLANK_AUDIO]` or `(music)`. */
export function spokenText(transcript: string): string {
  const spoken = transcript.replace(/\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|\*[^*]*\*/g, "");
  return /[\p{L}\p{N}]/u.test(spoken) ? transcript.trim() : "";
}

const ZH_WHISPER_PROMPT = "以下是普通话句子，使用简体中文。";

/**
 * Fast PCM silence check for 16-bit mono WAV recordings. Skips invoking Whisper on silent clips
 * (0ms instead of 1-2s of temperature fallback + Chinese prompt hallucinations).
 */
async function isSilentPcmWav(wavPath: string): Promise<boolean> {
  try {
    const bytes = await fs.readFile(wavPath);
    if (bytes.length < 64) return false;
    // Standard RIFF/WAVE PCM header check
    if (
      bytes[0] !== 0x52 ||
      bytes[1] !== 0x49 ||
      bytes[2] !== 0x46 ||
      bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 ||
      bytes[9] !== 0x41 ||
      bytes[10] !== 0x56 ||
      bytes[11] !== 0x45
    ) {
      return false;
    }
    // Locate "data" chunk (offset 12..128)
    let offset = 12;
    let dataStart = -1;
    let dataEnd = bytes.length;
    while (offset + 8 <= Math.min(bytes.length, 256)) {
      const size =
        bytes[offset + 4] |
        (bytes[offset + 5] << 8) |
        (bytes[offset + 6] << 16) |
        (bytes[offset + 7] << 24);
      if (
        bytes[offset] === 0x64 &&
        bytes[offset + 1] === 0x61 &&
        bytes[offset + 2] === 0x74 &&
        bytes[offset + 3] === 0x61
      ) {
        dataStart = offset + 8;
        if (size > 0) dataEnd = Math.min(bytes.length, dataStart + size);
        break;
      }
      if (size < 0) break;
      offset += 8 + size + (size % 2);
    }
    if (dataStart < 0 || dataEnd - dataStart < 64) return false;
    let peak = 0;
    // Sample every 8th 16-bit PCM frame (2kHz effective scan) for O(1) sub-millisecond check
    for (let i = dataStart; i + 1 < dataEnd; i += 16) {
      const lo = bytes[i];
      const hi = bytes[i + 1];
      let sample = lo | (hi << 8);
      if (sample >= 0x8000) sample -= 0x10000;
      const abs = sample < 0 ? -sample : sample;
      if (abs > peak) {
        peak = abs;
        if (peak >= 48) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** The text of a recording, empty when nobody spoke in it. */
export async function transcribeAudioFile(
  wavPath: string,
  opts?: { language?: SpeechLang; backend?: SttBackendResolution; skipSilenceCheck?: boolean },
): Promise<string> {
  const lang = opts?.language ?? "auto";
  const backend = opts?.backend;
  if (!opts?.skipSilenceCheck && (await isSilentPcmWav(wavPath))) return "";

  const curlFileFormArg = (p: string) =>
    `file=@"${p.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

  if (backend?.kind === "cloud-whisper" && backend.cloudUrl && backend.cloudKey) {
    const sttCaps = resolveProviderCapabilities(backend.cloudUrl).stt;
    const sttPath = sttCaps?.endpointPath ?? "/audio/transcriptions";
    const base = versionedApiBase(backend.cloudUrl);
    let endpoint = `${base}${sttPath}`;
    try {
      const u = new URL(base);
      u.pathname = `${u.pathname.replace(/\/+$/, "")}${sttPath}`;
      endpoint = u.toString();
    } catch {
      // keep raw concatenation fallback
    }
    const model = sttCaps?.model ?? "whisper-1";
    // Pass Authorization header via curl stdin (`-K -`) so the API key never appears in `ps` args
    const escapedKey = backend.cloudKey.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\r", "").replaceAll("\n", "");
    const curlArgs = [
      "-sS",
      "--max-time",
      "45",
      "-K",
      "-",
      "-X",
      "POST",
      endpoint,
      "-F",
      curlFileFormArg(wavPath),
      "-F",
      `model=${model}`,
      ...(lang !== "auto" ? ["-F", `language=${lang}`] : []),
      ...(lang === "zh" ? ["-F", `prompt=${ZH_WHISPER_PROMPT}`] : []),
    ];
    const res = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
      try {
        let stdout = "";
        let stderr = "";
        const child = spawn("curl", curlArgs, { stdin: "pipe", timeoutMs: 48_000 });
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
    let parsed: { text?: string; error?: { message?: string } };
    try {
      parsed = JSON.parse(res.stdout) as { text?: string; error?: { message?: string } };
    } catch {
      throw new Error(res.stdout.trim().slice(0, 200) || "Unexpected cloud transcription response");
    }
    if (parsed.error?.message) throw new Error(parsed.error.message);
    return spokenText(parsed.text ?? "");
  }

  const modelPath = backend?.whisperModel ?? (await findLocalWhisperModel());

  // Fast path: warm resident whisper-server (~150-250ms, zero cold model load)
  const warmMatches = Boolean(warmWhisperServer && warmWhisperReady && warmWhisperModelPath === modelPath);
  if (modelPath && (warmMatches || (await ensureWarmWhisperServer(modelPath)))) {
    try {
      touchWarmWhisperIdleTimer();
      const res = await run(
        "curl",
        [
          "-fsS",
          "--max-time",
          "25",
          "-X",
          "POST",
          `http://127.0.0.1:${WHISPER_SERVER_PORT}/inference`,
          "-F",
          curlFileFormArg(wavPath),
          "-F",
          "response_format=json",
          "-F",
          `language=${lang}`,
          "-F",
          "translate=false",
          ...(lang === "zh" ? ["-F", `prompt=${ZH_WHISPER_PROMPT}`] : []),
        ],
        { timeoutMs: 26_000 },
      );
      if (res.code === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout) as { text?: string };
        // Return even on silence/empty text — never fall back to cold-spawning whisper-cli to confirm silence
        if (typeof parsed.text === "string") {
          return spokenText(parsed.text);
        }
      }
      // Reset unhealthy/wedged warm daemon so subsequent dictations never stall 25s
      stopWarmWhisperServer();
    } catch {
      stopWarmWhisperServer();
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
    const command = toSpawnCommand(whisperCli, [
      "-m",
      modelPath,
      "-f",
      wavPath,
      "-l",
      lang,
      "-t",
      "6",
      "-bo",
      "2",
      "-sns",
      "-np",
      "--no-timestamps",
      ...(lang === "zh" ? ["--prompt", ZH_WHISPER_PROMPT] : []),
    ]);
    const child = spawn(command.cmd, command.args, { lines: true });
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
  return spokenText(
    splitLines(out)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" "),
  );
}
