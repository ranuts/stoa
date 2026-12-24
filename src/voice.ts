import * as fs from "fs/promises";
import os from "os";
import { type ChildProcess, run, spawn } from "process";
import { detectPlatform } from "./platform";

let activeVoice: ChildProcess | null = null;

export function stopSpeaking(): void {
  if (activeVoice) {
    try {
      activeVoice.kill();
    } catch {
      // ignore
    }
    activeVoice = null;
  }
}

export function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " code block ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[#*_~>\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 100% offline native TTS (zero extra RAM):
 * - macOS: `/usr/bin/say`
 * - Windows: PowerShell `System.Speech.Synthesis.SpeechSynthesizer`
 * - Linux: `espeak-ng` or `spd-say`
 */
export function speakOffline(text: string): boolean {
  stopSpeaking();
  const clean = cleanTextForSpeech(text).slice(0, 1200);
  if (!clean) return false;

  const platform = detectPlatform();
  try {
    let child: ChildProcess | null = null;
    if (platform === "macos") {
      child = spawn("/usr/bin/say", [clean]);
    } else if (platform === "windows") {
      const escaped = clean.replace(/'/g, "''");
      const ps = `Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${escaped}')`;
      child = spawn("powershell.exe", ["-NoProfile", "-Command", ps]);
    } else if (platform === "linux") {
      child = spawn("sh", [
        "-c",
        `if command -v espeak-ng >/dev/null 2>&1; then espeak-ng "$1"; elif command -v spd-say >/dev/null 2>&1; then spd-say "$1"; fi`,
        "--",
        clean,
      ]);
    }
    if (!child) return false;
    activeVoice = child;
    child.on("exit", () => {
      if (activeVoice === child) activeVoice = null;
    });
    return true;
  } catch {
    return false;
  }
}

export interface SttResult {
  ok: boolean;
  transcript?: string;
  error?: string;
}

/**
 * 100% offline short voice capture + transcription using local `whisper-cli`
 * (or `whisper-cpp`) + `rec` / `ffmpeg`. Records `durationSec` seconds of
 * 16 kHz mono WAV into a temp file and transcribes it locally.
 */
export async function recordAndTranscribeOffline(durationSec = 5): Promise<SttResult> {
  const platform = detectPlatform();
  if (platform !== "macos" && platform !== "linux") {
    return {
      ok: false,
      error: "Offline STT requires whisper-cli on macOS/Linux (or use OS dictation shortcut).",
    };
  }

  const whisperBins = [
    "/opt/homebrew/bin/whisper-cli",
    "/usr/local/bin/whisper-cli",
    "/usr/bin/whisper-cli",
  ];
  let whisperBin: string | null = null;
  for (const bin of whisperBins) {
    if (await fs.exists(bin).catch(() => false)) {
      whisperBin = bin;
      break;
    }
  }
  if (!whisperBin) {
    return {
      ok: false,
      error: "whisper-cli not found. Install via: brew install whisper-cpp sox",
    };
  }

  const home = os.homedir();
  const modelCandidates = [
    `${home}/.cache/whisper/ggml-base.bin`,
    `${home}/.cache/whisper/ggml-small.bin`,
    `${home}/Library/Application Support/Stoa/models/ggml-base.bin`,
    "/opt/homebrew/share/whisper-cpp/models/ggml-base.bin",
  ];
  let modelPath: string | null = null;
  for (const m of modelCandidates) {
    if (await fs.exists(m).catch(() => false)) {
      modelPath = m;
      break;
    }
  }
  if (!modelPath) {
    return {
      ok: false,
      error: "No Whisper GGML model found in ~/.cache/whisper/ggml-base.bin",
    };
  }

  const wavPath = `${process.env.TMPDIR ?? "/tmp"}/stoa-stt-${Date.now()}.wav`;
  try {
    const recCmd =
      platform === "macos"
        ? `if command -v rec >/dev/null 2>&1; then rec -q -r 16000 -c 1 -b 16 "${wavPath}" trim 0 ${durationSec}; else ffmpeg -y -f avfoundation -i ":0" -t ${durationSec} -ar 16000 -ac 1 "${wavPath}" >/dev/null 2>&1; fi`
        : `if command -v rec >/dev/null 2>&1; then rec -q -r 16000 -c 1 -b 16 "${wavPath}" trim 0 ${durationSec}; else arecord -d ${durationSec} -f S16_LE -r 16000 -c 1 "${wavPath}" >/dev/null 2>&1; fi`;

    const rec = await run("sh", ["-c", recCmd], { timeoutMs: (durationSec + 5) * 1000 });
    if (rec.code !== 0) {
      return { ok: false, error: "Audio capture failed (install sox or ffmpeg and grant mic access)." };
    }

    const tr = await run(whisperBin, ["-m", modelPath, "-f", wavPath, "-nt", "-l", "auto"], {
      timeoutMs: 25_000,
    });
    const text = tr.stdout.trim();
    if (!text) return { ok: false, error: "No speech detected." };
    return { ok: true, transcript: text };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await fs.unlink(wavPath).catch(() => undefined);
  }
}
