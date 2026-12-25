import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, run, spawn } from "process";
import { detectPlatform } from "./platform";

export interface VoiceRecordingHandle {
  wavPath: string;
  stop: () => Promise<string | null>;
}

export interface CliDependencyStatus {
  node: boolean;
  npx: boolean;
  gh: boolean;
  recorder: string | null;
  whisperCli: string | null;
}

let activeRecorder: ChildProcess | null = null;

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
  const [nodeBin, npxBin, ghBin, recorder, whisperCli] = await Promise.all([
    findFirstExisting(["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "node"]),
    findFirstExisting(["/opt/homebrew/bin/npx", "/usr/local/bin/npx", "/usr/bin/npx", "npx"]),
    findFirstExisting(["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "gh"]),
    findFirstExisting(
      [
        "/opt/homebrew/bin/rec",
        "/usr/local/bin/rec",
        "/opt/homebrew/bin/sox",
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
        "ffmpeg",
      ],
      ["-version"],
    ),
    findFirstExisting(
      [
        "/opt/homebrew/bin/whisper-cli",
        "/usr/local/bin/whisper-cli",
        "/usr/bin/whisper-cli",
        "whisper-cli",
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
  // ffmpeg fallback
  if (platform === "macos") {
    return ["-y", "-f", "avfoundation", "-i", ":0", "-ar", "16000", "-ac", "1", wavPath];
  }
  if (platform === "windows") {
    return ["-y", "-f", "dshow", "-i", "audio=Microphone", "-ar", "16000", "-ac", "1", wavPath];
  }
  return ["-y", "-f", "alsa", "-i", "default", "-ar", "16000", "-ac", "1", wavPath];
}

export async function startVoiceRecording(): Promise<VoiceRecordingHandle> {
  const deps = await checkExternalCliDependencies();
  if (!deps.recorder) {
    throw new Error("Voice recording requires `sox` (`brew install sox`) or `ffmpeg`.");
  }
  const dir = process.dataDir ? `${process.dataDir}/voice` : "/tmp/stoa-voice";
  await fs.mkdir(dir, { recursive: true });
  const wavPath = `${dir}/input-${Date.now().toString(36)}.wav`;
  const args = buildRecorderArgs(deps.recorder, wavPath);
  const child = spawn(deps.recorder, args, { lines: true });
  activeRecorder = child;

  return {
    wavPath,
    stop: () =>
      new Promise<string | null>((resolve) => {
        if (!activeRecorder) {
          resolve(null);
          return;
        }
        const proc = activeRecorder;
        activeRecorder = null;
        proc.on("exit", async () => {
          const exists = await fs.exists(wavPath).catch(() => false);
          resolve(exists ? wavPath : null);
        });
        try {
          proc.kill();
        } catch {
          resolve(null);
        }
      }),
  };
}

export function isVoiceRecording(): boolean {
  return activeRecorder !== null;
}

export async function transcribeAudioFile(
  wavPath: string,
  opts?: { language?: string },
): Promise<string> {
  const deps = await checkExternalCliDependencies();
  if (!deps.whisperCli) {
    throw new Error("Offline transcription requires `whisper-cpp` (`brew install whisper-cpp`).");
  }
  const modelPath = await findLocalWhisperModel();
  if (!modelPath) {
    throw new Error(
      "No Whisper GGML model (`ggml-*.bin`) found in `~/.cache/whisper` or Stoa models directory.",
    );
  }
  const lang = opts?.language ?? "auto";
  const out = await new Promise<string>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(
      deps.whisperCli!,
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
