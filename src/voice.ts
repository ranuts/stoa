import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, run, spawn } from "process";
import { detectPlatform } from "./platform";

export type SpeechLang = "auto" | "zh" | "en" | "ja" | "ko";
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
let activeSpeaker: ChildProcess | null = null;

async function findFirstExisting(
  candidates: string[],
  probeArgs: string[] = ["--version"],
): Promise<string | null> {
  for (const c of candidates) {
    try {
      const res = await run(c, probeArgs, { timeoutMs: 1500 });
      if (res.code === 0 || (res.stdout + res.stderr).trim().length > 0) {
        return c;
      }
    } catch {
      // binary not installed or not executable
    }
  }
  return null;
}

export async function checkExternalCliDependencies(): Promise<CliDependencyStatus> {
  const runtimeBinDir = process.dataDir ? `${process.dataDir}/runtime/bin` : "";
  const exe = detectPlatform() === "windows" ? ".exe" : "";
  const [nodeBin, npxBin, ghBin, recorder, whisperCli] = await Promise.all([
    findFirstExisting(["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "node"]),
    findFirstExisting(["/opt/homebrew/bin/npx", "/usr/local/bin/npx", "/usr/bin/npx", "npx"]),
    findFirstExisting(["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "gh"]),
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
  return {
    node: Boolean(nodeBin),
    npx: Boolean(npxBin),
    gh: Boolean(ghBin),
    recorder,
    whisperCli,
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
  const url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin";
  const res = await run("curl", ["-fSL", "-C", "-", "-o", dest, url], { timeoutMs: 300_000 });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `curl exit ${res.code}`);
  }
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
  const deps = await checkExternalCliDependencies();
  const model = deps.whisperCli ? await findLocalWhisperModel() : null;

  if (deps.recorder && deps.whisperCli && model) {
    return {
      kind: "whisper-local",
      recorder: deps.recorder,
      whisperCli: deps.whisperCli,
      whisperModel: model,
    };
  }

  const cloudUrl = cloud?.baseUrl?.trim().replace(/\/+$/, "") ?? "";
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
  const base = recorderBin.split("/").pop()?.toLowerCase() ?? "";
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

export async function startVoiceRecording(recorderBin?: string): Promise<VoiceRecordingHandle> {
  const rec = recorderBin ?? (await checkExternalCliDependencies()).recorder;
  if (!rec) {
    throw new Error("Voice recording requires `sox` or `ffmpeg`.");
  }
  const dir = process.dataDir ? `${process.dataDir}/voice` : "/tmp/stoa-voice";
  await fs.mkdir(dir, { recursive: true });
  const wavPath = `${dir}/input-${Date.now().toString(36)}.wav`;
  const args = buildRecorderArgs(rec, wavPath);
  const child = spawn(rec, args, { lines: true });
  activeRecorder = child;

  const stopInternal = (removeFile: boolean) =>
    new Promise<string | null>((resolve) => {
      if (!activeRecorder) {
        resolve(null);
        return;
      }
      const proc = activeRecorder;
      activeRecorder = null;
      proc.on("exit", async () => {
        if (removeFile) {
          await fs.unlink(wavPath).catch(() => undefined);
          resolve(null);
          return;
        }
        const exists = await fs.exists(wavPath).catch(() => false);
        resolve(exists ? wavPath : null);
      });
      try {
        proc.kill();
      } catch {
        resolve(null);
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

export function isVoiceRecording(): boolean {
  return activeRecorder !== null;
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
    const curlArgs = [
      "-sS",
      "-X",
      "POST",
      endpoint,
      "-H",
      `Authorization: Bearer ${backend.cloudKey}`,
      "-F",
      `file=@${wavPath}`,
      "-F",
      `model=${model}`,
      ...(lang !== "auto" ? ["-F", `language=${lang}`] : []),
    ];
    const res = await run("curl", curlArgs, { timeoutMs: 30_000 });
    if (res.code !== 0) throw new Error(res.stderr.trim() || `curl exit ${res.code}`);
    const parsed = JSON.parse(res.stdout) as { text?: string; error?: { message?: string } };
    if (parsed.error?.message) throw new Error(parsed.error.message);
    return (parsed.text ?? "").trim();
  }

  const whisperCli = backend?.whisperCli ?? (await checkExternalCliDependencies()).whisperCli;
  if (!whisperCli) {
    throw new Error("Offline transcription requires `whisper-cpp` (`brew install whisper-cpp`).");
  }
  const modelPath = backend?.whisperModel ?? (await findLocalWhisperModel());
  if (!modelPath) {
    throw new Error("No Whisper GGML model (`ggml-*.bin`) found.");
  }

  const out = await new Promise<string>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(
      whisperCli,
      ["-m", modelPath, "-f", wavPath, "-l", lang, "--no-timestamps"],
      { lines: true },
    );
    child.on("stdout", (line) => {
      stdout += `${line}\n`;
    });
    child.on("stderr", (line) => {
      stderr += `${line}\n`;
    });
    child.on("exit", (res) => {
      if ((res.code ?? 0) !== 0 && !stdout.trim()) {
        reject(new Error(stderr.trim() || `whisper-cli exit ${res.code}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------
// Multilingual Local Text-to-Speech (Read Aloud)
// ---------------------------------------------------------------------------

/**
 * Detects the dominant spoken language of a reply (`zh`, `ja`, `ko`, `en`)
 * so native OS TTS automatically selects the matching neural voice.
 */
export function detectSpeechLanguage(text: string): "zh" | "ja" | "ko" | "en" {
  let cjk = 0;
  let kana = 0;
  let hangul = 0;
  let latin = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) kana++;
    else if (code >= 0xac00 && code <= 0xd7af) hangul++;
    else if (code >= 0x4e00 && code <= 0x9fff) cjk++;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) latin++;
  }
  if (kana >= 3) return "ja";
  if (hangul >= 3) return "ko";
  if (cjk >= 4 && cjk * 2 >= latin) return "zh";
  return "en";
}

/**
 * Cleans Markdown formatting, fenced code blocks, raw URLs, and table pipes so
 * spoken Read-Aloud sounds natural instead of spelling out URLs and backticks.
 */
export function cleanTextForSpeech(markdown: string, lang?: "zh" | "ja" | "ko" | "en"): string {
  const detected = lang ?? detectSpeechLanguage(markdown);
  const codePlaceholder =
    detected === "zh" ? "（此处为一段代码）" : detected === "ja" ? "（コードブロック）" : " (code block) ";

  return markdown
    .replace(/```[\s\S]*?```/g, codePlaceholder)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>#|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 6000);
}

const MACOS_DEFAULT_VOICES: Record<"zh" | "ja" | "ko" | "en", string> = {
  zh: "Tingting",
  ja: "Kyoko",
  ko: "Yuna",
  en: "Samantha",
};

export function stopSpeaking(): void {
  if (!activeSpeaker) return;
  const proc = activeSpeaker;
  activeSpeaker = null;
  try {
    proc.kill();
  } catch {
    // ignore
  }
}

export function isSpeaking(): boolean {
  return activeSpeaker !== null;
}

/**
 * Speaks a reply aloud using zero-dependency native OS multilingual TTS
 * (macOS `/usr/bin/say`, Windows `SpeechSynthesizer`, Linux `spd-say`/`espeak-ng`).
 */
export function speakText(
  rawMarkdown: string,
  opts?: { lang?: SpeechLang; onEnd?: () => void },
): boolean {
  stopSpeaking();
  const detected =
    opts?.lang && opts.lang !== "auto" ? opts.lang : detectSpeechLanguage(rawMarkdown);
  const clean = cleanTextForSpeech(rawMarkdown, detected);
  if (!clean) {
    opts?.onEnd?.();
    return false;
  }

  const plat = detectPlatform();
  try {
    let child: ChildProcess;
    if (plat === "macos") {
      const voice = MACOS_DEFAULT_VOICES[detected];
      child = spawn("/usr/bin/say", ["-v", voice, clean], { lines: true });
    } else if (plat === "windows") {
      const escaped = clean.replace(/'/g, "''");
      child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak('${escaped}')`,
        ],
        { lines: true },
      );
    } else {
      child = spawn("spd-say", ["-l", detected, clean], { lines: true });
    }

    activeSpeaker = child;
    child.on("exit", () => {
      if (activeSpeaker === child) {
        activeSpeaker = null;
        opts?.onEnd?.();
      }
    });
    return true;
  } catch {
    activeSpeaker = null;
    opts?.onEnd?.();
    return false;
  }
}
