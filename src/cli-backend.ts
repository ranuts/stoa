import * as fs from "fs/promises";
import os from "os";
import process, { spawn } from "process";
import type { StreamChatResult } from "./client";
import { detectPlatform } from "./platform";
import { maskSecretsForCloud } from "./secret-mask";
import type { ChatMessage, TurnMetrics } from "./types";

export type CliAgentId = "claude" | "codex" | "gemini";

export interface CliAgentDefinition {
  id: CliAgentId;
  providerId: "claude-cli" | "codex-cli" | "gemini-cli";
  binaryName: string;
  baseUrl: string;
  label: string;
  labelZh: string;
  defaultModel: string;
  models: string[];
  installCmd: string;
  loginCmd: string;
}

export interface DetectedCliAgent {
  id: CliAgentId;
  providerId: "claude-cli" | "codex-cli" | "gemini-cli";
  label: string;
  labelZh: string;
  installed: boolean;
  binaryPath: string;
  version: string;
  installCmd: string;
  loginCmd: string;
}

export const CLI_AGENT_DEFINITIONS: Record<CliAgentId, CliAgentDefinition> = {
  claude: {
    id: "claude",
    providerId: "claude-cli",
    binaryName: "claude",
    baseUrl: "cli://claude",
    label: "Claude Code CLI (Subscription)",
    labelZh: "Claude Code CLI（官方订阅）",
    defaultModel: "sonnet",
    models: ["sonnet", "opus", "haiku"],
    installCmd: "npm install -g @anthropic-ai/claude-code",
    loginCmd: "claude login",
  },
  codex: {
    id: "codex",
    providerId: "codex-cli",
    binaryName: "codex",
    baseUrl: "cli://codex",
    label: "OpenAI Codex CLI (Subscription)",
    labelZh: "OpenAI Codex CLI（官方订阅）",
    defaultModel: "gpt-5.4",
    models: ["gpt-5.4", "gpt-5.3-codex", "o3"],
    installCmd: "npm install -g @openai/codex",
    loginCmd: "codex login",
  },
  gemini: {
    id: "gemini",
    providerId: "gemini-cli",
    binaryName: "gemini",
    baseUrl: "cli://gemini",
    label: "Google Gemini CLI (Subscription)",
    labelZh: "Google Gemini CLI（官方订阅）",
    defaultModel: "gemini-2.5-pro",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    installCmd: "npm install -g @google/gemini-cli",
    loginCmd: "gemini",
  },
};

export function parseCliBaseUrl(baseUrl: string): CliAgentId | null {
  const clean = (baseUrl || "").trim().toLowerCase();
  if (clean === "cli://claude" || clean.startsWith("cli://claude/")) return "claude";
  if (clean === "cli://codex" || clean.startsWith("cli://codex/")) return "codex";
  if (clean === "cli://gemini" || clean.startsWith("cli://gemini/")) return "gemini";
  return null;
}

export function isCliBackendUrl(baseUrl: string): boolean {
  return parseCliBaseUrl(baseUrl) !== null;
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pb[i] ?? 0) !== (pa[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
  }
  return b.localeCompare(a);
}

async function buildMergedPath(): Promise<string> {
  if (detectPlatform() === "windows") {
    return process.env.PATH ?? "";
  }
  const dirs: string[] = [];
  try {
    const home = os.homedir();
    dirs.push(
      `${home}/.local/bin`,
      `${home}/.npm-global/bin`,
      `${home}/.bun/bin`,
      `${home}/.cargo/bin`,
    );
    const nvmDir = `${home}/.nvm/versions/node`;
    const versions = await fs.readdir(nvmDir).catch(() => [] as string[]);
    const latest = versions.sort(compareSemverDesc)[0];
    if (latest) dirs.unshift(`${nvmDir}/${latest}/bin`);
  } catch {
    // ignore
  }
  dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin");
  const hostPath = process.env.PATH ?? "";
  if (hostPath) dirs.push(hostPath);
  return dirs.join(":");
}

async function resolveCliBinaryPath(binaryName: string): Promise<string | null> {
  const isWin = detectPlatform() === "windows";
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return "";
    }
  })();

  const candidates: string[] = isWin
    ? []
    : [`/opt/homebrew/bin/${binaryName}`, `/usr/local/bin/${binaryName}`];
  if (home && !isWin) {
    candidates.unshift(
      `${home}/.local/bin/${binaryName}`,
      `${home}/.npm-global/bin/${binaryName}`,
      `${home}/.bun/bin/${binaryName}`,
    );
    try {
      const nvmDir = `${home}/.nvm/versions/node`;
      const versions = await fs.readdir(nvmDir).catch(() => [] as string[]);
      for (const v of versions.sort(compareSemverDesc)) {
        candidates.push(`${nvmDir}/${v}/bin/${binaryName}`);
      }
    } catch {
      // ignore
    }
  }

  for (const candidate of candidates) {
    try {
      if (await fs.exists(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }

  // Fallback to PATH lookup via `where.exe` (Windows) or `/usr/bin/env which` (macOS/Linux)
  const mergedPath = await buildMergedPath();
  return new Promise<string | null>((resolve) => {
    let out = "";
    try {
      const child = isWin
        ? spawn("where.exe", [binaryName], { lines: true, timeoutMs: 2000 })
        : spawn("/usr/bin/env", [`PATH=${mergedPath}`, "which", binaryName], {
            lines: true,
            timeoutMs: 2000,
          });
      child.on("stdout", (line) => {
        if (!out && line.trim()) out = line.trim();
      });
      child.on("exit", (res) => {
        resolve((res.code ?? -1) === 0 && out ? out : null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function readCliVersion(binaryPath: string, mergedPath: string): Promise<string> {
  const isWin = detectPlatform() === "windows";
  return new Promise<string>((resolve) => {
    let firstLine = "";
    try {
      const child = isWin
        ? spawn(binaryPath, ["--version"], { lines: true, timeoutMs: 3000 })
        : spawn("/usr/bin/env", [`PATH=${mergedPath}`, binaryPath, "--version"], {
            lines: true,
            timeoutMs: 3000,
          });
      child.on("stdout", (line) => {
        if (!firstLine && line.trim()) firstLine = line.trim();
      });
      child.on("stderr", (line) => {
        if (!firstLine && line.trim()) firstLine = line.trim();
      });
      child.on("exit", () => {
        resolve(firstLine.slice(0, 64));
      });
    } catch {
      resolve("");
    }
  });
}

/**
 * Probes locally installed official subscription CLIs (`claude`, `codex`, `gemini`)
 * without ever reading or touching their OAuth tokens or credential files.
 */
export async function detectInstalledCliAgents(): Promise<DetectedCliAgent[]> {
  const mergedPath = await buildMergedPath();
  const ids: CliAgentId[] = ["claude", "codex", "gemini"];
  const results = await Promise.all(
    ids.map(async (id): Promise<DetectedCliAgent> => {
      const def = CLI_AGENT_DEFINITIONS[id];
      const bin = await resolveCliBinaryPath(def.binaryName);
      if (!bin) {
        return {
          id,
          providerId: def.providerId,
          label: def.label,
          labelZh: def.labelZh,
          installed: false,
          binaryPath: "",
          version: "",
          installCmd: def.installCmd,
          loginCmd: def.loginCmd,
        };
      }
      const version = await readCliVersion(bin, mergedPath);
      return {
        id,
        providerId: def.providerId,
        label: def.label,
        labelZh: def.labelZh,
        installed: true,
        binaryPath: bin,
        version,
        installCmd: def.installCmd,
        loginCmd: def.loginCmd,
      };
    }),
  );
  return results;
}

/**
 * Formats a multi-turn Stoa conversation into a single self-contained prompt
 * for stateless official CLI invocation (`--no-session-persistence` / `--ephemeral`).
 */
export function buildCliConversationPrompt(
  history: ChatMessage[],
  systemPrompt?: string,
): string {
  const cleanHistory = history.filter((m) => m.content.trim().length > 0);
  if (cleanHistory.length === 0) return "";

  const parts: string[] = [];
  const trimmedSys = (systemPrompt ?? "").trim();
  if (trimmedSys) {
    parts.push(`[System Instructions]\n${trimmedSys}`);
  }

  if (cleanHistory.length === 1 && cleanHistory[0].role === "user") {
    parts.push(cleanHistory[0].content.trim());
    return parts.join("\n\n");
  }

  // Include recent prior turns as conversation transcript, then highlight the latest user turn.
  const recent = cleanHistory.slice(-16);
  const prior = recent.slice(0, -1);
  const latest = recent[recent.length - 1];

  if (prior.length > 0) {
    const transcript = prior
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}:\n${m.content.trim()}`)
      .join("\n\n---\n\n");
    parts.push(`[Conversation History]\n${transcript}`);
  }

  parts.push(`[Current User Message]\n${latest.content.trim()}`);
  return parts.join("\n\n");
}

export interface CliSpawnSpec {
  binaryPath: string;
  args: string[];
  stdinText: string;
}

export function buildCliSpawnArgs(params: {
  agent: CliAgentId;
  binaryPath: string;
  model?: string;
  systemPrompt?: string;
  prompt: string;
  workspaceDir?: string;
  permissionMode?: "ask" | "readonly" | "auto";
  resumeSessionId?: string;
  persistSession?: boolean;
  imagePaths?: string[];
}): CliSpawnSpec {
  const {
    agent,
    binaryPath,
    model,
    systemPrompt,
    prompt,
    workspaceDir,
    permissionMode,
    resumeSessionId,
    persistSession,
    imagePaths,
  } = params;
  const cleanModel = (model ?? "").trim();
  const cleanWorkspace = (workspaceDir ?? "").trim();
  const cleanResume = (resumeSessionId ?? "").trim();
  const validImages = (imagePaths ?? []).filter((p) => p.trim().length > 0);
  const imageNote =
    validImages.length > 0
      ? `[Attached image file(s) — inspect them before answering]\n${validImages.map((p) => `- ${p}`).join("\n")}\n\n`
      : "";

  if (agent === "claude") {
    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
    ];
    if (cleanResume) {
      args.push("--resume", cleanResume);
    } else if (!persistSession) {
      args.push("--no-session-persistence");
    }
    if (cleanModel) {
      args.push("--model", cleanModel);
    }
    if (systemPrompt && systemPrompt.trim()) {
      args.push("--append-system-prompt", systemPrompt.trim());
    }
    if (permissionMode === "readonly") {
      args.push("--permission-mode", "plan");
    } else if (permissionMode === "auto") {
      args.push("--permission-mode", "acceptEdits");
    } else {
      args.push("--permission-mode", "default");
    }
    if (cleanWorkspace) {
      args.push("--add-dir", cleanWorkspace);
    }
    if (validImages.length > 0) {
      args.push("--add-dir", getTempDir());
    }
    return { binaryPath, args, stdinText: `${imageNote}${prompt}` };
  }

  if (agent === "codex") {
    const args: string[] = resumeSessionId
      ? [
          "exec",
          "resume",
          resumeSessionId,
          "--json",
          "--skip-git-repo-check",
          "-s",
          permissionMode === "auto" ? "workspace-write" : "read-only",
        ]
      : [
          "exec",
          "--json",
          ...(persistSession ? [] : ["--ephemeral"]),
          "--skip-git-repo-check",
          "-s",
          permissionMode === "auto" ? "workspace-write" : "read-only",
        ];
    if (cleanModel) {
      args.push("-m", cleanModel);
    }
    if (cleanWorkspace) {
      args.push("-C", cleanWorkspace);
    }
    for (const imgPath of validImages) {
      args.push("-i", imgPath);
    }
    // `-` instructs `codex exec` to read the prompt from stdin (avoids ARG_MAX limits).
    args.push("-");
    return { binaryPath, args, stdinText: prompt };
  }

  // Google Gemini CLI
  const args: string[] = ["--output-format", "stream-json"];
  if (resumeSessionId) {
    args.push("--resume", resumeSessionId);
  }
  if (cleanModel) {
    args.push("-m", cleanModel);
  }
  const geminiPrompt = cleanWorkspace
    ? `[Workspace: ${cleanWorkspace}]\n\n${imageNote}${prompt}`
    : `${imageNote}${prompt}`;
  return { binaryPath, args, stdinText: geminiPrompt };
}

export interface ParsedCliDelta {
  contentDelta?: string;
  reasoningDelta?: string;
  finalContent?: string;
  sessionId?: string;
  outputTokens?: number;
  promptTokens?: number;
  error?: string;
}

/**
 * Parses a single NDJSON line from `claude -p --output-format stream-json --verbose --include-partial-messages`.
 */
export function parseClaudeStreamLine(line: string): ParsedCliDelta | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const type = String(obj.type ?? "");
  const sessionId =
    typeof obj.session_id === "string" && obj.session_id.trim()
      ? obj.session_id.trim()
      : undefined;

  if (type === "system" && sessionId) {
    return { sessionId };
  }

  if (type === "stream_event" && obj.event && typeof obj.event === "object") {
    const ev = obj.event as Record<string, unknown>;
    if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
      const delta = ev.delta as Record<string, unknown>;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        return { contentDelta: delta.text };
      }
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        return { reasoningDelta: delta.thinking };
      }
    }
    return null;
  }

  if (type === "assistant" && obj.message && typeof obj.message === "object") {
    const msg = obj.message as { content?: Array<{ type?: string; text?: string; thinking?: string }> };
    if (Array.isArray(msg.content)) {
      const text = msg.content
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text ?? "")
        .join("");
      if (text) return { finalContent: text, sessionId };
    }
    return null;
  }

  if (type === "result") {
    if (obj.is_error === true) {
      const errText = typeof obj.result === "string" ? obj.result : "Claude CLI returned an error";
      return { error: errText };
    }
    const usage = obj.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    return {
      finalContent: typeof obj.result === "string" ? obj.result : undefined,
      sessionId,
      promptTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : undefined,
      outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : undefined,
    };
  }

  if (type === "error") {
    const errMsg =
      typeof obj.error === "string"
        ? obj.error
        : typeof (obj.error as { message?: string } | undefined)?.message === "string"
          ? String((obj.error as { message?: string }).message)
          : "Claude CLI error";
    return { error: errMsg };
  }

  return null;
}

/**
 * Parses a single JSONL line from `codex exec --json`.
 */
export function parseCodexStreamLine(line: string): ParsedCliDelta | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const type = String(obj.type ?? "");
  if (type === "thread.started" && typeof obj.thread_id === "string" && obj.thread_id.trim()) {
    return { sessionId: obj.thread_id.trim() };
  }
  if (
    (type === "item.completed" || type === "item.updated") &&
    obj.item &&
    typeof obj.item === "object"
  ) {
    const item = obj.item as { type?: string; text?: string; content?: Array<{ text?: string }> };
    const text =
      typeof item.text === "string"
        ? item.text
        : Array.isArray(item.content)
          ? item.content.map((c) => c.text ?? "").join("")
          : "";
    if (!text) return null;
    if (item.type === "reasoning") {
      return type === "item.completed" ? { reasoningDelta: `${text}\n` } : null;
    }
    if (item.type === "agent_message" || item.type === "message") {
      return type === "item.completed" ? { finalContent: text } : { contentDelta: "" };
    }
    return null;
  }

  if (type === "item.agent_message.delta" && typeof obj.delta === "string") {
    return { contentDelta: obj.delta };
  }

  if (type === "turn.completed" && obj.usage && typeof obj.usage === "object") {
    const usage = obj.usage as { input_tokens?: number; output_tokens?: number };
    return {
      promptTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : undefined,
      outputTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : undefined,
    };
  }

  if (type === "error" || type === "turn.failed") {
    const errObj = obj.error as { message?: string } | string | undefined;
    const msg =
      typeof obj.message === "string"
        ? obj.message
        : typeof errObj === "string"
          ? errObj
          : typeof errObj?.message === "string"
            ? errObj.message
            : "Codex CLI turn failed";
    return { error: msg };
  }

  return null;
}

/**
 * Parses a single NDJSON line from `gemini --output-format stream-json`.
 */
export function parseGeminiStreamLine(line: string): ParsedCliDelta | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const type = String(obj.type ?? "");
  const sessionId =
    typeof obj.session_id === "string" && obj.session_id.trim() ? obj.session_id.trim() : undefined;
  if (type === "init" && sessionId) {
    return { sessionId };
  }
  if (type === "message" && obj.role === "assistant" && typeof obj.content === "string") {
    return obj.delta === true
      ? { contentDelta: obj.content, sessionId }
      : { finalContent: obj.content, sessionId };
  }
  if (type === "result") {
    if (obj.status === "error") {
      return { error: typeof obj.error === "string" ? obj.error : "Gemini CLI error" };
    }
    const stats = obj.stats as { input_tokens?: number; output_tokens?: number } | undefined;
    return {
      finalContent: typeof obj.response === "string" ? obj.response : undefined,
      sessionId,
      promptTokens: typeof stats?.input_tokens === "number" ? stats.input_tokens : undefined,
      outputTokens: typeof stats?.output_tokens === "number" ? stats.output_tokens : undefined,
    };
  }
  if (type === "error") {
    return {
      error: typeof obj.message === "string" ? obj.message : "Gemini CLI error",
    };
  }
  return null;
}

export interface StreamCliBackendParams {
  agent: CliAgentId;
  modelId?: string;
  history: ChatMessage[];
  systemPrompt?: string;
  workspaceDir?: string;
  permissionMode?: "ask" | "readonly" | "auto";
  resumeSessionId?: string;
  onSessionId?: (sessionId: string) => void;
  signal?: AbortSignal;
  onDelta?: (delta: { content?: string; reasoning?: string }) => void;
}

function getTempDir(): string {
  const envTmp = (process.env.TMPDIR || process.env.TEMP || process.env.TMP || "").replace(
    /[\\/]+$/,
    "",
  );
  if (envTmp) return envTmp;
  return os.platform() === "win32" ? `${os.homedir()}\\AppData\\Local\\Temp` : "/tmp";
}

async function materializeLatestImages(history: ChatMessage[]): Promise<string[]> {
  const latestUser = [...history].reverse().find((m) => m.role === "user");
  const imgs = latestUser?.images ?? [];
  if (imgs.length === 0) return [];
  const written: string[] = [];
  const tmpDir = getTempDir();
  for (let i = 0; i < imgs.length; i++) {
    const m = imgs[i].dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) continue;
    const ext = m[1].toLowerCase().replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "") || "png";
    const filePath = `${tmpDir}/stoa-cli-img-${Date.now().toString(36)}-${i}.${ext}`;
    try {
      const binary = atob(m[2]);
      const bytes = new Uint8Array(binary.length);
      for (let j = 0; j < binary.length; j++) bytes[j] = binary.charCodeAt(j);
      await fs.writeFile(filePath, bytes);
      written.push(filePath);
    } catch {
      // skip invalid image
    }
  }
  return written;
}

/**
 * Executes a turn through the user's locally installed official CLI binary
 * (`claude`, `codex`, or `gemini`) as a child process. Supports `--resume`
 * native session continuity (Claude) and temporary image attachments.
 */
export async function streamCliBackend(
  params: StreamCliBackendParams,
): Promise<StreamChatResult> {
  const def = CLI_AGENT_DEFINITIONS[params.agent];
  const binaryPath = await resolveCliBinaryPath(def.binaryName);
  if (!binaryPath) {
    throw new Error(
      `${def.label} not found on this machine. Install via \`${def.installCmd}\` and sign in with \`${def.loginCmd}\`.`,
    );
  }

  const mergedPath = await buildMergedPath();
  // Always mask secrets across all history turns and system prompt before invoking cloud-backed CLIs.
  const maskedHistory = params.history.map((m) => ({
    ...m,
    content: maskSecretsForCloud(m.content).text,
  }));
  const maskedSystemPrompt = params.systemPrompt
    ? maskSecretsForCloud(params.systemPrompt).text
    : undefined;
  const tempImagePaths = await materializeLatestImages(params.history);

  const runOnce = (resumeId?: string): Promise<StreamChatResult> => {
    const useResume = Boolean(resumeId);
    const latestTurn = maskedHistory[maskedHistory.length - 1];
    const promptText =
      useResume && latestTurn
        ? latestTurn.content.trim() || "Please inspect the attached image(s)."
        : buildCliConversationPrompt(
            maskedHistory,
            params.agent === "claude" ? undefined : maskedSystemPrompt,
          );
    const spec = buildCliSpawnArgs({
      agent: params.agent,
      binaryPath,
      model: params.modelId || def.defaultModel,
      systemPrompt: params.agent === "claude" && !useResume ? maskedSystemPrompt : undefined,
      prompt: promptText,
      workspaceDir: params.workspaceDir,
      permissionMode: params.permissionMode,
      resumeSessionId: useResume ? resumeId : undefined,
      persistSession: Boolean(params.onSessionId),
      imagePaths: tempImagePaths,
    });

    const startedAt = Date.now();
    const isWin = detectPlatform() === "windows";
    const IDLE_TIMEOUT_MS = 5 * 60_000;
    const HARD_TIMEOUT_MS = 15 * 60_000;

    return new Promise<StreamChatResult>((resolve, reject) => {
      if (params.signal?.aborted) {
        reject(new Error("Request aborted"));
        return;
      }
      let streamedContent = "";
      let streamedReasoning = "";
      const finalFallbackChunks: string[] = [];
      let stderrBuf = "";
      let streamError = "";
      let sawStructuredEvent = false;
      let promptTokens: number | undefined;
      let outputTokens: number | undefined;
      let settled = false;

      const child = isWin
        ? spawn(spec.binaryPath, spec.args, { lines: true, stdin: "pipe" })
        : spawn(
            "/usr/bin/env",
            [`PATH=${mergedPath}`, spec.binaryPath, ...spec.args],
            { lines: true, stdin: "pipe" },
          );

      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let hardTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTimers = () => {
        if (idleTimer) clearTimeout(idleTimer);
        if (hardTimer) clearTimeout(hardTimer);
        idleTimer = null;
        hardTimer = null;
      };

      const failWithTimeout = (reason: string) => {
        clearTimers();
        try {
          child.kill();
        } catch {
          // ignore
        }
        if (!settled) {
          settled = true;
          params.signal?.removeEventListener("abort", onAbort);
          reject(new Error(`${def.label} timed out (${reason})`));
        }
      };

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => failWithTimeout("5m idle"), IDLE_TIMEOUT_MS);
      };

      resetIdleTimer();
      hardTimer = setTimeout(() => failWithTimeout("15m limit"), HARD_TIMEOUT_MS);

      const onAbort = () => {
        clearTimers();
        try {
          child.kill();
        } catch {
          // ignore
        }
        if (!settled) {
          settled = true;
          reject(new Error("Request aborted"));
        }
      };

      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener("abort", onAbort, { once: true });
      }

      const parser =
        params.agent === "claude"
          ? parseClaudeStreamLine
          : params.agent === "codex"
            ? parseCodexStreamLine
            : parseGeminiStreamLine;

      child.on("stdout", (line) => {
        resetIdleTimer();
        const parsed = parser(line);
        if (parsed) {
          sawStructuredEvent = true;
          if (parsed.sessionId) {
            params.onSessionId?.(parsed.sessionId);
          }
          if (parsed.error) {
            streamError = parsed.error;
          }
          if (parsed.reasoningDelta) {
            streamedReasoning += parsed.reasoningDelta;
            params.onDelta?.({ reasoning: parsed.reasoningDelta });
          }
          if (parsed.contentDelta) {
            streamedContent += parsed.contentDelta;
            params.onDelta?.({ content: parsed.contentDelta });
          }
          if (parsed.finalContent) {
            if (finalFallbackChunks[finalFallbackChunks.length - 1] !== parsed.finalContent) {
              finalFallbackChunks.push(parsed.finalContent);
            }
          }
          if (typeof parsed.promptTokens === "number") {
            promptTokens = parsed.promptTokens;
          }
          if (typeof parsed.outputTokens === "number") {
            outputTokens = parsed.outputTokens;
          }
          return;
        }

        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("{")) {
          const chunk = `${line}\n`;
          streamedContent += chunk;
          params.onDelta?.({ content: chunk });
        }
      });

      child.on("stderr", (line) => {
        if (stderrBuf.length < 4000) {
          stderrBuf += `${line}\n`;
        }
      });

      child.on("exit", (res) => {
        clearTimers();
        params.signal?.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;

        const finalFallbackContent = finalFallbackChunks.join("\n\n").trim();
        if (!streamedContent && finalFallbackContent) {
          streamedContent = finalFallbackContent;
          params.onDelta?.({ content: finalFallbackContent });
        }

        const exitCode = res.code ?? -1;
        if (streamError) {
          reject(new Error(`${def.label}: ${streamError}`));
          return;
        }
        if (exitCode !== 0 && (!streamedContent.trim() || !sawStructuredEvent)) {
          const detail =
            stderrBuf.trim().split("\n").slice(-3).join(" | ") ||
            (!sawStructuredEvent && streamedContent.trim() ? streamedContent.trim().slice(0, 240) : "") ||
            `exit code ${exitCode}`;
          const loginHint =
            /auth|login|unauthorized|not logged in|api key|credential/i.test(detail)
              ? ` (Run \`${def.loginCmd}\` in Terminal first)`
              : "";
          reject(new Error(`${def.label} failed: ${detail}${loginHint}`));
          return;
        }

        const wallMs = Math.max(1, Date.now() - startedAt);
        const metrics: TurnMetrics = {
          wallMs,
          promptN: promptTokens,
          predictedN: outputTokens,
          predTps:
            outputTokens && wallMs > 0 ? Number(((outputTokens / wallMs) * 1000).toFixed(1)) : undefined,
        };

        resolve({
          metrics,
          toolCalls: [],
          finishReason: "stop",
        });
      });

      try {
        child.write(spec.stdinText);
        child.end();
      } catch (err) {
        clearTimers();
        try {
          child.kill();
        } catch {
          // ignore
        }
        params.signal?.removeEventListener("abort", onAbort);
        if (!settled) {
          settled = true;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });
  };

  try {
    if (params.agent === "claude" && params.resumeSessionId) {
      try {
        return await runOnce(params.resumeSessionId);
      } catch (err) {
        if (params.signal?.aborted) throw err;
        return await runOnce(undefined);
      }
    }
    return await runOnce(undefined);
  } finally {
    for (const p of tempImagePaths) {
      await fs.unlink(p).catch(() => undefined);
    }
  }
}
