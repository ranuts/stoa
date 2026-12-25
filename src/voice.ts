import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, run, spawn } from "process";
import { parseInlineMarkdown, parseMarkdown, type MarkdownInline } from "ranlexer/markdown";
import { detectPlatform } from "./platform";

function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

function splitLines(text: string): string[] {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
}

function stripUrlsAndCollapseWhitespace(text: string): string {
  let out = "";
  let i = 0;
  let prevSpace = true;
  while (i < text.length) {
    if (
      (text.startsWith("http://", i) || text.startsWith("https://", i)) &&
      (i === 0 || text.charCodeAt(i - 1) <= 32)
    ) {
      while (i < text.length && text.charCodeAt(i) > 32) i++;
      continue;
    }
    const ch = text.charCodeAt(i);
    if (ch <= 32) {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += text[i];
      prevSpace = false;
    }
    i++;
  }
  return out.trim();
}

function inlinesToPlainText(inlines: MarkdownInline[]): string {
  return inlines.map((n) => n.text).join("");
}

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
 * Cleans Markdown formatting, fenced code blocks, raw URLs, and table pipes using
 * `ranlexer/markdown` AST parsing (zero regex) so spoken Read-Aloud sounds natural.
 */
export function cleanTextForSpeech(markdown: string, lang?: "zh" | "ja" | "ko" | "en"): string {
  const detected = lang ?? detectSpeechLanguage(markdown);
  const codePlaceholder =
    detected === "zh" ? "（此处为一段代码）" : detected === "ja" ? "（コードブロック）" : " (code block) ";

  const blocks = parseMarkdown(markdown);
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "code":
        parts.push(codePlaceholder);
        break;
      case "heading":
      case "paragraph":
      case "blockquote":
        parts.push(inlinesToPlainText(block.inlines));
        break;
      case "list":
        for (const item of block.items) {
          parts.push(inlinesToPlainText(parseInlineMarkdown(item)));
        }
        break;
      case "table":
        parts.push(block.headers.map((h) => inlinesToPlainText(parseInlineMarkdown(h))).join(" "));
        for (const row of block.rows) {
          parts.push(row.map((c) => inlinesToPlainText(parseInlineMarkdown(c))).join(" "));
        }
        break;
      case "math":
        parts.push(block.content);
        break;
      case "hr":
        break;
    }
  }
  return stripUrlsAndCollapseWhitespace(parts.join(" ")).slice(0, 6000);
}

const MACOS_DEFAULT_VOICES: Record<"zh" | "ja" | "ko" | "en", string> = {
  zh: "Tingting",
  ja: "Kyoko",
  ko: "Yuna",
  en: "Samantha",
};

const NEURAL_VOICES: Record<"zh" | "ja" | "ko" | "en", { voice: string; xmlLang: string }> = {
  zh: { voice: "zh-CN-XiaoxiaoNeural", xmlLang: "zh-CN" },
  en: { voice: "en-US-AriaNeural", xmlLang: "en-US" },
  ja: { voice: "ja-JP-NanamiNeural", xmlLang: "ja-JP" },
  ko: { voice: "ko-KR-SunHiNeural", xmlLang: "ko-KR" },
};

let speakGeneration = 0;

function escapeXml(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&apos;";
    else out += ch;
  }
  return out;
}

const NEURAL_TTS_NODE_SCRIPT = `
const fs=require("fs"),crypto=require("crypto");
const [voice,xmlLang,textPath,outPath]=process.argv.slice(1);
const text=fs.readFileSync(textPath,"utf8");
const TOKEN="6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_COPY="Copyright (C) Microsoft Corporation. All rights reserved.";
const SW1={w:0xEF0569FB,s:0x76F50F34,p:0xC3EFEA97},SW2={w:0xC31713DB,s:0x1881CE3C,p:0x35BD1EC9};
const MX1=[0xCF98B111,0x87085B9F,0x12CEB96D,0x257E1D83],MX2=[0xA27416F5,0xD38396FF,0x7C932B89,0xBFA49F69];
const sh=v=>((v<<16)|(v>>>16))>>>0;
const st=(w,k,m)=>{const s=Math.imul(w,k)+Math.imul(sh(w),m.w);const p=Math.imul(sh(s),m.s)>>>0;return(Math.imul(sh(p),m.p)+p)>>>0;};
const sm=(v,ms)=>{for(const m of ms)v=Math.imul(sh(v),m)>>>0;return v;};
function secMsGec(){
  let ticks=Math.floor(Date.now()/1000)+11644473600;ticks-=ticks%300;
  const msg=Buffer.from(EDGE_COPY+ticks+"0000000"+TOKEN,"utf8");
  const digest=crypto.createHash("sha256").update(msg).digest();
  const k1=(digest.readUInt32LE(0)|1)>>>0,k2=(digest.readUInt32LE(4)|1)>>>0;
  const pad=Buffer.alloc(Math.ceil(msg.length/8)*8);msg.copy(pad);
  let swapSum=0,lastSwap=0,mix=0,mixSum=0;
  for(let o=0;o<pad.length;o+=8){
    const w1=pad.readUInt32LE(o),w2=pad.readUInt32LE(o+4);
    const s1=st(w1,k1,SW1);lastSwap=st(w2,k2,SW2);
    swapSum=(swapSum+s1+lastSwap)>>>0;
    mix=sm(Math.imul(mix+w1,k1),MX1);mixSum=(mixSum+mix)>>>0;
    mix=sm(Math.imul(mix+w2,k2),MX2);mixSum=(mixSum+mix)>>>0;
  }
  const c=Buffer.alloc(8);c.writeUInt32LE((lastSwap^mix)>>>0,0);c.writeUInt32LE((swapSum^mixSum)>>>0,4);
  return c.toString("hex").toUpperCase()+"-"+digest.toString("hex").toUpperCase();
}
const reqId=crypto.randomUUID().replace(/-/g,"");
const url="wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken="+TOKEN+"&Sec-MS-GEC="+secMsGec()+"&Sec-MS-GEC-Version=2-143.0.3650.96&ConnectionId="+reqId;
const ws=new WebSocket(url,{headers:{"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0","Origin":"chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"}});
const chunks=[];
const timer=setTimeout(()=>{try{ws.close();}catch{}process.exit(1);},12000);
ws.onopen=()=>{
  ws.send('Content-Type:application/json; charset=utf-8\\r\\nPath:speech.config\\r\\n\\r\\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
  ws.send('X-RequestId:'+reqId+'\\r\\nContent-Type:application/ssml+xml\\r\\nPath:ssml\\r\\n\\r\\n<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="'+xmlLang+'"><voice name="'+voice+'">'+text+'</voice></speak>');
};
ws.onmessage=async(ev)=>{
  if(typeof ev.data==="string"){
    if(ev.data.includes("Path:turn.end")){
      clearTimeout(timer);
      if(!chunks.length)process.exit(1);
      fs.writeFileSync(outPath,Buffer.concat(chunks));
      ws.close();
      process.exit(0);
    }
  }else{
    const buf=Buffer.from(await ev.data.arrayBuffer());
    const idx=buf.indexOf(Buffer.from("Path:audio\\r\\n"));
    if(idx!==-1)chunks.push(buf.subarray(idx+12));
  }
};
ws.onerror=()=>{clearTimeout(timer);process.exit(1);};
`.trim();

export function stopSpeaking(): void {
  speakGeneration++;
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

function speakWithOsNativeFallback(
  clean: string,
  detected: "zh" | "ja" | "ko" | "en",
  gen: number,
  onEnd?: () => void,
): void {
  if (gen !== speakGeneration) return;
  const plat = detectPlatform();
  try {
    let child: ChildProcess;
    if (plat === "macos") {
      const voice = MACOS_DEFAULT_VOICES[detected];
      child = spawn("/usr/bin/say", ["-v", voice, clean], { lines: true });
    } else if (plat === "windows") {
      const escaped = clean.replaceAll("'", "''");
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
        onEnd?.();
      }
    });
  } catch {
    activeSpeaker = null;
    onEnd?.();
  }
}

function splitAfterDelimiters(text: string, delimiters: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (delimiters.includes(text[i])) {
      const part = text.slice(start, i + 1).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * Splits cleaned speech text into natural chunks with an ultra-short first
 * chunk (<= 48 chars) so Neural TTS begins speaking in ~250-350ms while
 * subsequent chunks prefetch in parallel.
 */
export function splitSpeechSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const rawSentences = splitAfterDelimiters(trimmed, "。！？.!?\n");

  const chunks: string[] = [];
  for (let i = 0; i < rawSentences.length; i++) {
    const s = rawSentences[i];
    if (chunks.length === 0) {
      // Keep first chunk ultra-short for ~300ms time-to-first-audio
      if (s.length <= 48) {
        chunks.push(s);
      } else {
        const sub = splitAfterDelimiters(s, "，,；;：:");
        let first = "";
        let rest = "";
        for (const part of sub) {
          if (!rest && (first.length === 0 || first.length + part.length <= 48)) {
            first += part;
          } else {
            rest += part;
          }
        }
        chunks.push(first.trim() || s.slice(0, 48));
        if (rest.trim()) chunks.push(rest.trim());
      }
      continue;
    }

    const last = chunks[chunks.length - 1];
    if (chunks.length > 1 && last.length + s.length <= 160) {
      chunks[chunks.length - 1] = `${last} ${s}`.trim();
    } else {
      chunks.push(s);
    }
  }
  return chunks.slice(0, 24);
}

async function synthesizeNeuralChunk(
  nodeBin: string,
  meta: { voice: string; xmlLang: string },
  chunkText: string,
  dir: string,
  tag: string,
): Promise<string | null> {
  const textPath = `${dir}/tts-${tag}.txt`;
  const mp3Path = `${dir}/tts-${tag}.mp3`;
  await fs.writeFile(textPath, escapeXml(chunkText));
  const synth = await run(
    nodeBin,
    ["-e", NEURAL_TTS_NODE_SCRIPT, meta.voice, meta.xmlLang, textPath, mp3Path],
    { timeoutMs: 12_000 },
  ).catch(() => null);
  await fs.unlink(textPath).catch(() => undefined);
  if (!synth || synth.code !== 0 || !(await fs.exists(mp3Path).catch(() => false))) {
    await fs.unlink(mp3Path).catch(() => undefined);
    return null;
  }
  return mp3Path;
}

function playMp3Once(mp3Path: string, gen: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (gen !== speakGeneration) {
      void fs.unlink(mp3Path).catch(() => undefined);
      resolve(false);
      return;
    }
    try {
      const player = spawn("/usr/bin/afplay", [mp3Path], { lines: true });
      activeSpeaker = player;
      player.on("exit", () => {
        void fs.unlink(mp3Path).catch(() => undefined);
        if (activeSpeaker === player) activeSpeaker = null;
        resolve(gen === speakGeneration);
      });
    } catch {
      void fs.unlink(mp3Path).catch(() => undefined);
      resolve(false);
    }
  });
}

/**
 * Speaks a reply aloud using a sentence-streaming Neural TTS pipeline
 * (`XiaoxiaoNeural` / `AriaNeural` / `NanamiNeural` / `SunHiNeural` via
 * zero-dependency WebSocket + `/usr/bin/afplay`). Sentence #1 plays in
 * ~250-350ms while Sentence #2 prefetches in parallel for 0ms gaps.
 */
export function speakText(
  rawMarkdown: string,
  opts?: { lang?: SpeechLang; onEnd?: () => void },
): boolean {
  stopSpeaking();
  const gen = speakGeneration;
  const detected =
    opts?.lang && opts.lang !== "auto" ? opts.lang : detectSpeechLanguage(rawMarkdown);
  const clean = cleanTextForSpeech(rawMarkdown, detected);
  const chunks = splitSpeechSentences(clean);
  if (chunks.length === 0) {
    opts?.onEnd?.();
    return false;
  }

  const plat = detectPlatform();
  void (async () => {
    try {
      const nodeBin = await findFirstExisting([
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
        "node",
      ]);
      if (!nodeBin || plat !== "macos") {
        speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
        return;
      }
      const dir = process.dataDir ? `${process.dataDir}/voice` : "/tmp/stoa-voice";
      await fs.mkdir(dir, { recursive: true });
      const stamp = Date.now().toString(36);
      const meta = NEURAL_VOICES[detected];

      // Kick off Chunk 0 immediately; prefetch Chunk i+1 while Chunk i plays
      let nextPromise: Promise<string | null> | null = synthesizeNeuralChunk(
        nodeBin,
        meta,
        chunks[0],
        dir,
        `${stamp}-0`,
      );

      for (let i = 0; i < chunks.length; i++) {
        if (gen !== speakGeneration) {
          const orphan = await nextPromise;
          if (orphan) void fs.unlink(orphan).catch(() => undefined);
          return;
        }
        const currentMp3 = await nextPromise;
        if (gen !== speakGeneration) {
          if (currentMp3) void fs.unlink(currentMp3).catch(() => undefined);
          return;
        }
        if (!currentMp3) {
          if (i === 0) {
            speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
            return;
          }
          break;
        }
        nextPromise =
          i + 1 < chunks.length
            ? synthesizeNeuralChunk(nodeBin, meta, chunks[i + 1], dir, `${stamp}-${i + 1}`)
            : null;

        const continued = await playMp3Once(currentMp3, gen);
        if (!continued) {
          if (nextPromise) {
            const orphan = await nextPromise;
            if (orphan) void fs.unlink(orphan).catch(() => undefined);
          }
          return;
        }
      }

      if (gen === speakGeneration) {
        opts?.onEnd?.();
      }
    } catch {
      speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
    }
  })();

  return true;
}
