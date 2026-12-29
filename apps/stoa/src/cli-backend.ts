import * as fs from "fs/promises";
import os from "os";
import process, { spawn } from "process";
import { computed, signal, untracked } from "nsh";
import type { AcpContentBlock, AcpNormalizedToolEvent, CliPermission } from "@stoa/core/protocol";
import { getOrCreateAcpClient, probeAcpServer, type AcpServerLaunchSpec } from "./acp-client";
import type { StreamChatResult } from "./inference/client";
import { quickModels, type CloudProviderId, type CloudProviderPreset } from "./inference/cloud-presets";
import { friendlyModelName } from "./inference/model-names";
import { detectPlatform, nvmBinDirs, userProgramEnv, userProgramPath } from "./platform";
import { maskSecretsForCloud } from "./secret-mask";
import type { ChatMessage, ReasoningEffort, Session, TurnMetrics } from "./types";

export type BuiltinCliAgentId = "claude" | "codex" | "gemini" | "agy";
export type CliAgentId = BuiltinCliAgentId | (string & {});

export interface CliAcpConfig {
  /** Binary names probed in priority order for ACP stdio transport (e.g. `["claude-agent-acp", "claude-code-acp"]`). */
  binaries: string[];
  /** CLI arguments passed to launch the ACP stdio server (e.g. `["acp", "--stdio"]`). */
  args: string[];
  /** Optional command to install an external ACP adapter when not bundled with the CLI. */
  adapterInstallCmd?: string;
}

export interface CliAgentDefinition {
  id: CliAgentId;
  providerId: CloudProviderId;
  binaryName: string;
  baseUrl: string;
  label: string;
  labelZh: string;
  defaultModel: string;
  models: string[];
  installCmd: string;
  loginCmd: string;
  /** True when the CLI accepts system prompt via a dedicated CLI flag instead of inlining into the prompt. */
  supportsSystemPromptFlag?: boolean;
  /** Optional Agent Client Protocol (ACP v1) stdio transport preferred over raw stream-json piping. */
  acp?: CliAcpConfig;
}

export type CliAuthStatus = "ready" | "needs_login" | "not_installed" | "unknown";

/** What the last scan found; null before the first one ends. Written by `store/cli-status.ts` only. */
export const detectedCliAgents = signal<DetectedCliAgent[] | null>(null);
/** Reactive map of CLI providerIds (`claude-cli`/`codex-cli`/`gemini-cli`/`agy-cli`) that are installed & logged in. */
export const readyCliProviderIds = computed<Record<string, boolean>>(() =>
  Object.fromEntries(
    (detectedCliAgents() ?? []).map((c) => [c.providerId, c.installed && c.authStatus === "ready"]),
  ),
);
/** The permission mode each program is configured with, by agent, as far as it told. */
export const cliOwnModes = signal<Partial<Record<CliAgentId, string>>>({});

function noteOwnMode(agent: CliAgentId, mode: string): void {
  if (mode) cliOwnModes.update((prev) => (prev[agent] === mode ? prev : { ...prev, [agent]: mode }));
}

/** By provider, a chosen model its program did not take, and the one that answers instead, if it says so. */
export const cliRefusedModels = signal<Partial<Record<CloudProviderId, { wanted: string; used: string }>>>({});

function noteModel(providerId: CloudProviderId, wanted: string, used: string | null): void {
  cliRefusedModels.update((prev) => {
    if (used !== null) return { ...prev, [providerId]: { wanted, used } };
    return prev[providerId] ? { ...prev, [providerId]: undefined } : prev;
  });
}

export const cliDetectionDone = computed<boolean>(() => detectedCliAgents() !== null);

/** A model as the CLI itself names it. */
export interface CliModelInfo {
  /** What the CLI takes as `--model`; an alias such as `opus` follows the newest version. */
  id: string;
  name: string;
  /** Superseded: still works, but does not belong in a short list. */
  isOlder: boolean;
}

/** What each CLI last said about its models. Empty for one that cannot say. */
export const cliModelInfo = signal<Partial<Record<CloudProviderId, CliModelInfo[]>>>({});

/** The name to show for a provider's model, with its version when the CLI told it. */
export function providerModelName(providerId: string | undefined, model: string): string {
  const known = cliModelInfo()[providerId as CloudProviderId]?.find((m) => m.id === model);
  return known?.name ?? friendlyModelName(model);
}

export function isOlderCliModel(providerId: CloudProviderId, model: string): boolean {
  return cliModelInfo()[providerId]?.find((m) => m.id === model)?.isOlder === true;
}

/** `quickModels`, but what the CLI itself recommends when it told which models are current. */
export function quickProviderModels(
  prov: CloudProviderPreset,
  fetched?: string[],
  current?: string,
): string[] {
  if (!cliModelInfo()[prov.id] || !fetched?.length) return quickModels(prov, fetched, current);
  const currentOnes = fetched.filter((m) => !isOlderCliModel(prov.id, m));
  return [...new Set([...(current ? [current] : []), ...currentOnes])];
}

export interface DetectedCliAgent {
  id: CliAgentId;
  providerId: CloudProviderId;
  baseUrl: string;
  defaultModel: string;
  label: string;
  labelZh: string;
  installed: boolean;
  authStatus: CliAuthStatus;
  accountLabel?: string;
  /** Whether the agent is running over standard ACP v1 or raw CLI stream-json fallback. */
  transport?: "acp" | "cli";
  acpAdapterInstallCmd?: string;
  discoveredModels: string[];
  binaryPath: string;
  version: string;
  installCmd: string;
  loginCmd: string;
}

export interface CliSpawnSpec {
  binaryPath: string;
  args: string[];
  stdinText: string;
}

export interface CliSpawnBuildInput {
  binaryPath: string;
  model?: string;
  systemPrompt?: string;
  prompt: string;
  workspaceDir?: string;
  permissionMode?: CliPermission;
  reasoningEffort?: ReasoningEffort;
  resumeSessionId?: string;
  persistSession?: boolean;
  imagePaths?: string[];
  /** Private per-turn directory containing materialized images (never system `/tmp`). */
  imageDir?: string;
}

export interface ParsedCliDelta {
  contentDelta?: string;
  reasoningDelta?: string;
  finalContent?: string;
  /** True when `finalContent` is the terminal result summary (replaces prior partial fallbacks instead of duplicating). */
  authoritativeFinal?: boolean;
  sessionId?: string;
  outputTokens?: number;
  promptTokens?: number;
  toolEvents?: AcpNormalizedToolEvent[];
  permissionDenials?: string[];
  error?: string;
}

export interface CliProbeContext {
  binaryPath: string;
  programEnv: string[];
  home: string;
  runProbe: (
    binaryPath: string,
    args: string[],
    programEnv: string[],
    timeoutMs?: number,
    stdinText?: string,
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
}

export interface CliAgentDriver {
  definition: CliAgentDefinition;
  probeAuthAndModels: (
    ctx: CliProbeContext,
  ) => Promise<{ authStatus: CliAuthStatus; accountLabel?: string; discoveredModels: string[] }>;
  buildSpawnArgs: (input: CliSpawnBuildInput) => CliSpawnSpec;
  parseStreamLine: (line: string) => ParsedCliDelta | null;
}

function mergeUniqueModels(discovered: string[], defaults: string[]): string[] {
  const out: string[] = [];
  for (const m of [...discovered, ...defaults]) {
    const clean = m.trim();
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

function formatImageAttachmentNote(validImages: string[]): string {
  return validImages.length > 0
    ? `[Attached image file(s) — inspect them before answering]\n${validImages.map((p) => `- ${p}`).join("\n")}\n\n`
    : "";
}

/**
 * The name to start a Windows CLI by, from what `where.exe` found. nsh.json grants only these
 * names, and npm also installs a script without an extension that Windows cannot run.
 */
export function windowsCliCommand(binaryName: string, found: string[]): string | null {
  for (const path of found) {
    if (/\.exe$/i.test(path)) return binaryName;
    if (/\.cmd$/i.test(path)) return `${binaryName}.cmd`;
  }
  return null;
}

/** `isKnown` is false when the lookup ran out of time, so the program may still be there. */
interface CliLookup {
  path: string | null;
  isKnown: boolean;
}

async function resolveCliBinaryPath(binaryName: string): Promise<string | null> {
  return (await lookUpCliBinary(binaryName)).path;
}

async function lookUpCliBinary(binaryName: string): Promise<CliLookup> {
  const isWin = detectPlatform() === "windows";
  if (!isWin) {
    const home = os.homedir();
    const candidates = [
      `${home}/.local/bin/${binaryName}`,
      `${home}/.npm-global/bin/${binaryName}`,
      `${home}/.bun/bin/${binaryName}`,
      `/opt/homebrew/bin/${binaryName}`,
      `/usr/local/bin/${binaryName}`,
      ...(await nvmBinDirs()).map((dir) => `${dir}/${binaryName}`),
    ];
    for (const candidate of candidates) {
      if (await fs.exists(candidate).catch(() => false)) return { path: candidate, isKnown: true };
    }
  }

  // Fallback to PATH lookup via `where.exe` (Windows) or `/usr/bin/env which` (macOS/Linux)
  const mergedPath = await userProgramPath();
  return new Promise<CliLookup>((resolve) => {
    const found: string[] = [];
    try {
      const child = isWin
        ? spawn("where.exe", [binaryName], { lines: true, timeoutMs: 2000 })
        : spawn("/usr/bin/env", [`PATH=${mergedPath}`, "which", binaryName], {
            lines: true,
            timeoutMs: 2000,
          });
      child.on("stdout", (line) => {
        if (line.trim()) found.push(line.trim());
      });
      child.on("exit", (res) => {
        const path = isWin ? windowsCliCommand(binaryName, found) : (found[0] ?? null);
        resolve({ path: res.code === 0 ? path : null, isKnown: typeof res.code === "number" });
      });
    } catch {
      resolve({ path: null, isKnown: true });
    }
  });
}

/** The exit code `runCliProbe` gives for a program that did not finish, so its answer is not known. */
const NO_ANSWER = -1;

async function runCliProbe(
  binaryPath: string,
  args: string[],
  programEnv: string[],
  timeoutMs = 3500,
  stdinText?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const isWin = detectPlatform() === "windows";
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const stdin = stdinText === undefined ? {} : { stdin: "pipe" as const };
    try {
      const child = isWin
        ? spawn(binaryPath, args, { lines: true, timeoutMs, ...stdin })
        : spawn("/usr/bin/env", [...programEnv, binaryPath, ...args], {
            lines: true,
            timeoutMs,
            ...stdin,
          });
      child.on("stdout", (line) => {
        if (stdout.length < 16_384) stdout += `${line}\n`;
      });
      child.on("stderr", (line) => {
        if (stderr.length < 8_192) stderr += `${line}\n`;
      });
      child.on("exit", (res) => {
        resolve({ code: res.code ?? NO_ANSWER, stdout: stdout.trim(), stderr: stderr.trim() });
      });
      if (stdinText !== undefined) {
        child.write(stdinText);
        child.end();
      }
    } catch {
      resolve({ code: NO_ANSWER, stdout: "", stderr: "" });
    }
  });
}

async function readCliVersion(binaryPath: string, programEnv: string[]): Promise<string> {
  const res = await runCliProbe(binaryPath, ["--version"], programEnv, 3000);
  const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine.slice(0, 64);
}

/**
 * Parses `claude auth status` JSON output into a compliant auth status & account label
 * (reads only non-secret status metadata reported by the official CLI).
 */
export function parseClaudeAuthStatusOutput(raw: string): {
  authStatus: CliAuthStatus;
  accountLabel?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) {
    if (/logged\s*in/i.test(trimmed) && !/not\s+logged\s*in/i.test(trimmed)) {
      return { authStatus: "ready" };
    }
    if (/not\s+logged\s*in|unauthenticated/i.test(trimmed)) {
      return { authStatus: "needs_login" };
    }
    return { authStatus: "unknown" };
  }
  try {
    const obj = JSON.parse(trimmed) as {
      loggedIn?: boolean;
      email?: string;
      subscriptionType?: string;
      planTier?: string;
      authMethod?: string;
      loginExpiresAt?: string;
    };
    if (obj.loggedIn === true) {
      const sub = obj.subscriptionType
        ? obj.subscriptionType.charAt(0).toUpperCase() + obj.subscriptionType.slice(1)
        : obj.authMethod || "";
      const parts = [sub, obj.email].filter((p): p is string => Boolean(p && p.trim()));
      const accountLabel = parts.length > 0 ? parts.join(" · ") : undefined;
      if (typeof obj.loginExpiresAt === "string" && obj.loginExpiresAt.trim()) {
        const expMs = Date.parse(obj.loginExpiresAt);
        if (Number.isFinite(expMs) && expMs < Date.now()) {
          return { authStatus: "needs_login", accountLabel };
        }
      }
      return {
        authStatus: "ready",
        accountLabel,
      };
    }
    if (obj.loggedIn === false) {
      return { authStatus: "needs_login" };
    }
  } catch {
    // ignore malformed JSON
  }
  return { authStatus: "unknown" };
}

/**
 * Parses `codex login status` stdout/stderr & exit code into auth status & account label.
 */
export function parseCodexLoginStatusOutput(
  code: number,
  output: string,
): { authStatus: CliAuthStatus; accountLabel?: string } {
  const clean = output.trim();
  if (/not\s+logged\s*in/i.test(clean)) {
    return { authStatus: "needs_login" };
  }
  if (code === 0 && /logged\s*in/i.test(clean)) {
    const m = clean.match(/logged\s*in\s+(?:using|with|as)\s+(.+)$/i);
    return {
      authStatus: "ready",
      accountLabel: m?.[1]?.trim().slice(0, 48) || "ChatGPT",
    };
  }
  if (code === NO_ANSWER) return { authStatus: "unknown" };
  return code === 0 ? { authStatus: "ready" } : { authStatus: "needs_login" };
}

/**
 * Extracts model slugs from Codex CLI's local `~/.codex/models_cache.json` (if present).
 */
export function parseCodexModelsCache(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as
      | { models?: Array<{ slug?: string; id?: string; visibility?: string }> }
      | Array<{ slug?: string; id?: string }>;
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
    const ids = list
      .filter((m) => !("visibility" in m) || m.visibility !== "hide")
      .map((m) => String(m.slug ?? m.id ?? "").trim())
      .filter(Boolean);
    return Array.from(new Set(ids)).slice(0, 16);
  } catch {
    return [];
  }
}

/**
 * Extracts live model IDs from `gemini models -o json` or plain-text `gemini --list-models`
 * output (ignoring leading status lines such as `Loaded cached credentials.`).
 */
export function parseGeminiModelsOutput(raw: string): string[] {
  const text = (raw || "").trim();
  if (!text) return [];
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(text.slice(start, end + 1)) as Array<{
        modelId?: string;
        id?: string;
        name?: string;
      }>;
      if (Array.isArray(arr)) {
        const ids = arr
          .map((item) => String(item?.modelId ?? item?.id ?? item?.name ?? "").trim())
          .filter(Boolean);
        if (ids.length > 0) return Array.from(new Set(ids)).slice(0, 24);
      }
    } catch {
      // fall through to plain-text parsing
    }
  }
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    // Plain `--list-models` prints headers like `gemini-2.5-pro (gemini-2.5-pro)` or `auto (Auto)`
    const m = /^([a-z0-9][a-z0-9._-]*)\s+\([^)]+\)\s*$/i.exec(line.trim());
    if (m?.[1]) out.push(m[1]);
  }
  return Array.from(new Set(out)).slice(0, 24);
}

/**
 * Extracts live model IDs from `agy models` output (`<model-id>\t<Display Name>`),
 * ignoring terminal spinner lines (`\r...Fetching available models...`).
 */
export function parseAgyModelsOutput(raw: string): string[] {
  const out: string[] = [];
  for (const segment of (raw || "").replaceAll("\r", "\n").split("\n")) {
    const clean = segment.trim();
    if (!clean || /^error:/i.test(clean) || /fetching\s+available\s+models/i.test(clean)) continue;
    const tabIdx = clean.indexOf("\t");
    // Accept either `<model-id>\t<Display Name>` rows or a standalone single-token model slug;
    // reject multi-word error/status prose lines (e.g. "Failed to fetch models").
    const candidate =
      tabIdx > 0 ? clean.slice(0, tabIdx).trim() : !/\s/.test(clean) ? clean : "";
    if (/^[a-z0-9][a-z0-9._-]{2,}$/i.test(candidate)) {
      out.push(candidate);
    }
  }
  return Array.from(new Set(out)).slice(0, 32);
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
    const msg = obj.message as {
      content?: Array<{
        type?: string;
        id?: string;
        name?: string;
        input?: unknown;
        text?: string;
        thinking?: string;
      }>;
    };
    if (Array.isArray(msg.content)) {
      const text = msg.content
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text ?? "")
        .join("");
      if (obj.is_api_error_message === true || typeof obj.error === "string") {
        return { error: text || String(obj.error ?? "Claude CLI API error"), sessionId };
      }
      const toolEvents: AcpNormalizedToolEvent[] = [];
      for (const b of msg.content) {
        if (b.type === "tool_use" && b.name) {
          let args = "{}";
          let filePath: string | undefined;
          try {
            args = JSON.stringify(b.input ?? {});
            if (b.input && typeof b.input === "object") {
              const inp = b.input as Record<string, unknown>;
              const p = inp.file_path ?? inp.path;
              if (typeof p === "string" && p.trim()) filePath = p.trim();
            }
          } catch {
            // ignore unserializable input
          }
          toolEvents.push({
            phase: "start",
            id: b.id || `claude_tc_${toolEvents.length}`,
            name: b.name,
            args,
            filePath,
            isEdit: /edit|write|notebookedit/i.test(b.name),
          });
        }
      }
      if (text || toolEvents.length > 0) {
        return {
          finalContent: text || undefined,
          toolEvents: toolEvents.length > 0 ? toolEvents : undefined,
          sessionId,
        };
      }
    }
    return null;
  }

  if (type === "user" && obj.message && typeof obj.message === "object") {
    const msg = obj.message as {
      content?: Array<{
        type?: string;
        tool_use_id?: string;
        content?: unknown;
        is_error?: boolean;
      }>;
    };
    if (Array.isArray(msg.content)) {
      const toolEvents: AcpNormalizedToolEvent[] = [];
      for (const b of msg.content) {
        if (b.type === "tool_result" && b.tool_use_id) {
          const out =
            typeof b.content === "string"
              ? b.content
              : Array.isArray(b.content)
                ? b.content
                    .map((c) => (typeof (c as { text?: unknown })?.text === "string" ? String((c as { text: string }).text) : ""))
                    .filter(Boolean)
                    .join("\n")
                : "";
          toolEvents.push({
            phase: b.is_error ? "failed" : "complete",
            id: b.tool_use_id,
            name: "tool",
            args: "{}",
            result: out.slice(0, 2000),
          });
        }
      }
      if (toolEvents.length > 0) return { toolEvents, sessionId };
    }
    return null;
  }

  if (type === "result") {
    if (obj.is_error === true) {
      const errText = typeof obj.result === "string" ? obj.result : "Claude CLI returned an error";
      return { error: errText };
    }
    const usage = obj.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    const rawDenials = Array.isArray(obj.permission_denials)
      ? (obj.permission_denials as Array<{ tool_name?: string; tool?: string }>)
      : [];
    const permissionDenials = rawDenials
      .map((d) => String(d?.tool_name ?? d?.tool ?? "").trim())
      .filter(Boolean);
    return {
      finalContent: typeof obj.result === "string" ? obj.result : undefined,
      authoritativeFinal: true,
      sessionId,
      promptTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : undefined,
      outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : undefined,
      permissionDenials: permissionDenials.length > 0 ? permissionDenials : undefined,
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
    (type === "item.started" || type === "item.completed" || type === "item.updated") &&
    obj.item &&
    typeof obj.item === "object"
  ) {
    const item = obj.item as {
      id?: string;
      type?: string;
      text?: string;
      command?: string;
      aggregated_output?: string;
      exit_code?: number;
      status?: string;
      tool?: string;
      changes?: Array<{ path?: string; kind?: string }>;
      content?: Array<{ text?: string }>;
    };
    if (
      item.type === "command_execution" ||
      item.type === "file_change" ||
      item.type === "mcp_tool_call" ||
      item.type === "web_search"
    ) {
      const id = item.id || `codex_tc_${item.type}`;
      const phase: AcpNormalizedToolEvent["phase"] =
        type === "item.started"
          ? "start"
          : item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0)
            ? "failed"
            : type === "item.completed"
              ? "complete"
              : "update";
      const filePath = item.changes?.[0]?.path;
      const name =
        item.type === "command_execution"
          ? "run_shell"
          : item.type === "file_change"
            ? "edit_file"
            : item.tool || item.type;
      const args =
        item.command
          ? JSON.stringify({ command: item.command })
          : filePath
            ? JSON.stringify({ path: filePath })
            : "{}";
      return {
        toolEvents: [
          {
            phase,
            id,
            name,
            args,
            result: item.aggregated_output ? item.aggregated_output.slice(0, 2000) : undefined,
            filePath,
            isEdit: item.type === "file_change",
          },
        ],
      };
    }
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

/**
 * Parses a single NDJSON line from `agy --output-format stream-json -p=...`.
 */
export function parseAgyStreamLine(line: string): ParsedCliDelta | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const ev = String(obj.event ?? "");
  const topConvId =
    typeof obj.conversation_id === "string" && obj.conversation_id.trim()
      ? obj.conversation_id.trim()
      : undefined;

  if (ev === "init") {
    return topConvId ? { sessionId: topConvId } : null;
  }

  if (ev === "step_update" && obj.step_update && typeof obj.step_update === "object") {
    const su = obj.step_update as {
      conversation_id?: string;
      text_delta?: string;
      thinking_delta?: string;
      thought_delta?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const sessionId = su.conversation_id?.trim() || topConvId;
    const contentDelta = typeof su.text_delta === "string" && su.text_delta ? su.text_delta : undefined;
    const reasoningRaw = su.thinking_delta ?? su.thought_delta;
    const reasoningDelta =
      typeof reasoningRaw === "string" && reasoningRaw ? reasoningRaw : undefined;
    const promptTokens =
      typeof su.usage?.input_tokens === "number" ? su.usage.input_tokens : undefined;
    const outputTokens =
      typeof su.usage?.output_tokens === "number" ? su.usage.output_tokens : undefined;
    if (contentDelta || reasoningDelta || promptTokens !== undefined || outputTokens !== undefined) {
      return { contentDelta, reasoningDelta, sessionId, promptTokens, outputTokens };
    }
    return null;
  }

  if (ev === "error") {
    const errMsg =
      typeof obj.error === "string"
        ? obj.error
        : typeof obj.message === "string"
          ? obj.message
          : typeof (obj.error as { message?: string } | undefined)?.message === "string"
            ? String((obj.error as { message?: string }).message)
            : "Antigravity CLI error";
    return { error: errMsg };
  }

  if (ev === "result" && obj.result && typeof obj.result === "object") {
    const res = obj.result as {
      conversation_id?: string;
      status?: string;
      response?: string;
      error?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    if (String(res.status ?? "").toUpperCase() === "ERROR") {
      return { error: res.error || "Antigravity CLI error" };
    }
    return {
      finalContent: typeof res.response === "string" ? res.response : undefined,
      sessionId: res.conversation_id?.trim() || topConvId,
      promptTokens: typeof res.usage?.input_tokens === "number" ? res.usage.input_tokens : undefined,
      outputTokens: typeof res.usage?.output_tokens === "number" ? res.usage.output_tokens : undefined,
    };
  }

  return null;
}

/** Asks for the account's models without starting a turn. The user's hooks and MCP servers stay off. */
const CLAUDE_MODELS_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--settings",
  JSON.stringify({ disableAllHooks: true }),
];
const CLAUDE_MODELS_REQUEST = `${JSON.stringify({
  type: "control_request",
  request_id: "models",
  request: { subtype: "initialize" },
})}\n`;
/** Takes about a second; a cold start on a busy computer takes longer. */
const CLAUDE_MODELS_TIMEOUT_MS = 10_000;
const CLAUDE_MODELS_MAX_AGE_MS = 60 * 60_000;

/** Reads the models from the answer to `initialize`; empty when this version of the CLI gives none. */
export function parseClaudeModelsOutput(raw: string): CliModelInfo[] {
  for (const line of raw.split("\n")) {
    if (!line.includes('"control_response"')) continue;
    try {
      const msg = JSON.parse(line) as {
        response?: {
          response?: { models?: Array<{ value?: unknown; displayName?: unknown; overflow?: unknown }> };
        };
      };
      const models = msg.response?.response?.models;
      if (!Array.isArray(models)) continue;
      return models.flatMap((m) =>
        // "default" is one of the others under a second name
        typeof m.value === "string" && m.value && m.value !== "default"
          ? [
              {
                id: m.value,
                name:
                  typeof m.displayName === "string" && m.displayName
                    ? m.displayName
                    : friendlyModelName(m.value),
                isOlder: m.overflow === true,
              },
            ]
          : [],
      );
    } catch {
      // Not the answer; the next line may be
    }
  }
  return [];
}

/**
 * Without the flag Claude Code uses its own settings, the folder's included. `-p` cannot answer a
 * prompt, so a mode that asks before every change would only refuse them.
 */
export function claudePipeModeArgs(permissionMode: string | undefined, ownMode: string): string[] {
  if (permissionMode === "own") return [];
  if (permissionMode !== "auto") return ["--permission-mode", "plan"];
  return ["", "default", "manual"].includes(ownMode) ? ["--permission-mode", "acceptEdits"] : [];
}

export function parseClaudeOwnMode(raw: string): string {
  return /"current_permission_mode":"(\w+)"/.exec(raw)?.[1] ?? "";
}

let claudeModels: { key: string; at: number; models: CliModelInfo[] } | null = null;

/** The models of the signed-in account, asked again after an update, another login or an hour. */
async function readClaudeModels(ctx: CliProbeContext, accountLabel = ""): Promise<CliModelInfo[]> {
  const version = await ctx.runProbe(ctx.binaryPath, ["--version"], ctx.programEnv, 3000);
  const key = [ctx.binaryPath, version.stdout, accountLabel].join("\n");
  const isFresh =
    claudeModels?.key === key && Date.now() - claudeModels.at < CLAUDE_MODELS_MAX_AGE_MS;
  if (claudeModels && isFresh) return claudeModels.models;
  const res = await ctx.runProbe(
    ctx.binaryPath,
    CLAUDE_MODELS_ARGS,
    ctx.programEnv,
    CLAUDE_MODELS_TIMEOUT_MS,
    CLAUDE_MODELS_REQUEST,
  );
  const models = parseClaudeModelsOutput(res.stdout);
  noteOwnMode("claude", parseClaudeOwnMode(res.stdout));
  if (models.length > 0) claudeModels = { key, at: Date.now(), models };
  // No answer this time says nothing against what the same program said before
  else if (claudeModels?.key === key) return claudeModels.models;
  return models;
}

const claudeDriver: CliAgentDriver = {
  definition: {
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
    supportsSystemPromptFlag: true,
    acp: {
      binaries: ["claude-agent-acp", "claude-code-acp"],
      args: [],
      adapterInstallCmd: "bun add -g @agentclientprotocol/claude-agent-acp",
    },
  },
  async probeAuthAndModels(ctx) {
    const res = await ctx.runProbe(ctx.binaryPath, ["auth", "status"], ctx.programEnv, 3500);
    const parsed = parseClaudeAuthStatusOutput(res.stdout || res.stderr);
    const extraModels: string[] = [];
    if (ctx.home) {
      try {
        const raw = await fs.readFile(`${ctx.home}/.claude/settings.json`, "utf8");
        const cfg = JSON.parse(raw) as { model?: string };
        if (typeof cfg.model === "string" && cfg.model.trim()) {
          extraModels.push(cfg.model.trim());
        }
      } catch {
        // ignore missing settings
      }
    }
    const reported = parsed.authStatus === "ready" ? await readClaudeModels(ctx, parsed.accountLabel) : [];
    const ids = reported.length > 0 ? reported.map((m) => m.id) : this.definition.models;
    const known = reported.length > 0 ? reported : undefined;
    cliModelInfo.update((prev) =>
      // Without an answer the login known before stays, and so do its models
      parsed.authStatus === "unknown" || prev["claude-cli"] === known ? prev : { ...prev, "claude-cli": known },
    );
    return {
      ...parsed,
      discoveredModels: mergeUniqueModels(
        // The first is what a new connection and a failover use: the user's own choice, or the default
        [...extraModels, ...ids.filter((id) => id === this.definition.defaultModel)],
        ids,
      ),
    };
  },
  buildSpawnArgs(input) {
    const cleanModel = (input.model ?? "").trim();
    const cleanWorkspace = (input.workspaceDir ?? "").trim();
    const cleanResume = (input.resumeSessionId ?? "").trim();
    const validImages = (input.imagePaths ?? []).filter((p) => p.trim().length > 0);
    const imageNote = formatImageAttachmentNote(validImages);
    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
    ];
    if (cleanResume) {
      args.push("--resume", cleanResume);
    } else if (!input.persistSession) {
      args.push("--no-session-persistence");
    }
    if (cleanModel) {
      args.push("--model", cleanModel);
    }
    if (input.reasoningEffort && input.reasoningEffort !== "none") {
      args.push("--effort", input.reasoningEffort);
    }
    if (input.systemPrompt && input.systemPrompt.trim()) {
      args.push("--append-system-prompt", input.systemPrompt.trim());
    }
    args.push(...claudePipeModeArgs(input.permissionMode, untracked(cliOwnModes).claude ?? ""));
    if (cleanWorkspace) {
      args.push("--add-dir", cleanWorkspace);
    }
    if (validImages.length > 0) {
      const targetImgDir =
        (input.imageDir ?? "").trim() || validImages[0].replace(/[/\\][^/\\]+$/, "");
      if (targetImgDir) {
        args.push("--add-dir", targetImgDir);
      }
    }
    return { binaryPath: input.binaryPath, args, stdinText: `${imageNote}${input.prompt}` };
  },
  parseStreamLine: parseClaudeStreamLine,
};

/** Without the flag Codex uses the sandbox the user configured. */
function codexSandboxArgs(permission: CliPermission | undefined): string[] {
  if (permission === "own") return [];
  return ["-s", permission === "auto" ? "workspace-write" : "read-only"];
}

const codexDriver: CliAgentDriver = {
  definition: {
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
    acp: {
      binaries: ["codex-acp"],
      args: [],
      adapterInstallCmd: "bun add -g @zed-industries/codex-acp",
    },
  },
  async probeAuthAndModels(ctx) {
    const res = await ctx.runProbe(ctx.binaryPath, ["login", "status"], ctx.programEnv, 3500);
    const parsed = parseCodexLoginStatusOutput(res.code, `${res.stdout}\n${res.stderr}`);
    const extraModels: string[] = [];
    const liveCacheModels: string[] = [];
    if (ctx.home) {
      try {
        const toml = await fs.readFile(`${ctx.home}/.codex/config.toml`, "utf8");
        const m = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        if (m?.[1]?.trim()) extraModels.push(m[1].trim());
      } catch {
        // ignore
      }
      try {
        const cacheRaw = await fs.readFile(`${ctx.home}/.codex/models_cache.json`, "utf8");
        liveCacheModels.push(...parseCodexModelsCache(cacheRaw));
      } catch {
        // ignore
      }
    }
    return {
      ...parsed,
      discoveredModels:
        liveCacheModels.length > 0
          ? mergeUniqueModels(extraModels, liveCacheModels)
          : mergeUniqueModels(extraModels, this.definition.models),
    };
  },
  buildSpawnArgs(input) {
    const cleanModel = (input.model ?? "").trim();
    const cleanWorkspace = (input.workspaceDir ?? "").trim();
    const cleanResume = (input.resumeSessionId ?? "").trim();
    const validImages = (input.imagePaths ?? []).filter((p) => p.trim().length > 0);
    const args: string[] = cleanResume
      ? [
          "exec",
          "resume",
          cleanResume,
          "--json",
          "--skip-git-repo-check",
          ...codexSandboxArgs(input.permissionMode),
        ]
      : [
          "exec",
          "--json",
          ...(input.persistSession ? [] : ["--ephemeral"]),
          "--skip-git-repo-check",
          ...codexSandboxArgs(input.permissionMode),
        ];
    if (cleanModel) {
      args.push("-m", cleanModel);
    }
    if (input.reasoningEffort && input.reasoningEffort !== "none") {
      args.push("-c", `model_reasoning_effort=${input.reasoningEffort}`);
    }
    if (cleanWorkspace) {
      args.push("-C", cleanWorkspace);
    }
    for (const imgPath of validImages) {
      args.push("-i", imgPath);
    }
    args.push("-");
    return { binaryPath: input.binaryPath, args, stdinText: input.prompt };
  },
  parseStreamLine: parseCodexStreamLine,
};

const geminiDriver: CliAgentDriver = {
  definition: {
    id: "gemini",
    providerId: "gemini-cli",
    binaryName: "gemini",
    baseUrl: "cli://gemini",
    label: "Google Gemini CLI (Subscription)",
    labelZh: "Google Gemini CLI（官方订阅）",
    defaultModel: "auto",
    models: ["auto", "gemini-2.5-pro", "gemini-2.5-flash"],
    installCmd: "npm install -g @google/gemini-cli",
    loginCmd: "gemini",
    acp: {
      binaries: ["gemini"],
      args: ["--experimental-acp"],
    },
  },
  async probeAuthAndModels(ctx) {
    let accountLabel: string | undefined;
    let hasCredsFile = false;
    let selectedType = "";
    const extraModels: string[] = [];
    if (ctx.home) {
      try {
        const acctRaw = await fs.readFile(`${ctx.home}/.gemini/google_accounts.json`, "utf8");
        const acct = JSON.parse(acctRaw) as { active?: string };
        if (typeof acct.active === "string" && acct.active.trim()) {
          accountLabel = acct.active.trim();
        }
      } catch {
        // ignore
      }
      try {
        const setRaw = await fs.readFile(`${ctx.home}/.gemini/settings.json`, "utf8");
        const setObj = JSON.parse(setRaw) as {
          security?: { auth?: { selectedType?: string } };
          model?: { name?: string } | string;
        };
        selectedType = String(setObj.security?.auth?.selectedType ?? "");
        const customModel =
          typeof setObj.model === "string" ? setObj.model : setObj.model?.name;
        if (typeof customModel === "string" && customModel.trim()) {
          extraModels.push(customModel.trim());
        }
      } catch {
        // ignore
      }
      try {
        const st = await fs.stat(`${ctx.home}/.gemini/oauth_creds.json`);
        hasCredsFile = st.size > 10;
      } catch {
        hasCredsFile = false;
      }
    }
    const hasEnvKey = Boolean(process.env.GEMINI_API_KEY?.trim());
    const authStatus: CliAuthStatus =
      hasCredsFile || hasEnvKey || (Boolean(accountLabel) && Boolean(selectedType))
        ? "ready"
        : "needs_login";
    if (!accountLabel && hasEnvKey) {
      accountLabel = "GEMINI_API_KEY";
    }
    let liveModels: string[] = [];
    if (authStatus === "ready") {
      const jsonRes = await ctx.runProbe(ctx.binaryPath, ["models", "-o", "json"], ctx.programEnv, 5000);
      liveModels = parseGeminiModelsOutput(`${jsonRes.stdout}\n${jsonRes.stderr}`);
      if (liveModels.length === 0) {
        const listRes = await ctx.runProbe(ctx.binaryPath, ["--list-models"], ctx.programEnv, 5000);
        liveModels = parseGeminiModelsOutput(`${listRes.stdout}\n${listRes.stderr}`);
      }
    }
    return {
      authStatus,
      accountLabel,
      discoveredModels:
        liveModels.length > 0
          ? mergeUniqueModels(extraModels, liveModels)
          : mergeUniqueModels(extraModels, this.definition.models),
    };
  },
  buildSpawnArgs(input) {
    const cleanModel = (input.model ?? "").trim();
    const cleanWorkspace = (input.workspaceDir ?? "").trim();
    const cleanResume = (input.resumeSessionId ?? "").trim();
    const validImages = (input.imagePaths ?? []).filter((p) => p.trim().length > 0);
    const imageNote = formatImageAttachmentNote(validImages);
    const args: string[] = ["--output-format", "stream-json"];
    if (input.permissionMode === "readonly") {
      args.push("--approval-mode", "plan");
    } else if (input.permissionMode === "auto") {
      args.push("--approval-mode", "auto_edit");
    } else if (input.permissionMode === "ask") {
      args.push("--approval-mode", "default");
    }
    if (cleanResume) {
      args.push("--resume", cleanResume);
    }
    if (cleanModel) {
      args.push("-m", cleanModel);
    }
    const geminiPrompt = cleanWorkspace
      ? `[Workspace: ${cleanWorkspace}]\n\n${imageNote}${input.prompt}`
      : `${imageNote}${input.prompt}`;
    return { binaryPath: input.binaryPath, args, stdinText: geminiPrompt };
  },
  parseStreamLine: parseGeminiStreamLine,
};

const agyDriver: CliAgentDriver = {
  definition: {
    id: "agy",
    providerId: "agy-cli",
    binaryName: "agy",
    baseUrl: "cli://agy",
    label: "Antigravity CLI (Subscription)",
    labelZh: "Antigravity CLI（官方订阅）",
    defaultModel: "gemini-4-neon-high",
    models: ["gemini-4-neon-high", "gemini-4-carbon-high", "claude-sonnet-5-5-high"],
    installCmd: "agy install",
    loginCmd: "agy login",
    acp: {
      binaries: ["agy"],
      args: ["acp", "--stdio"],
    },
  },
  async probeAuthAndModels(ctx) {
    // Query live models directly from `agy models` stdout only on exit code 0 (never reading credential secrets)
    const modelsRes = await ctx.runProbe(ctx.binaryPath, ["models"], ctx.programEnv, 8000);
    const liveModels = modelsRes.code === 0 ? parseAgyModelsOutput(modelsRes.stdout) : [];
    if (liveModels.length > 0) {
      return {
        authStatus: "ready",
        discoveredModels: liveModels,
      };
    }
    // Transient network error or not logged in: verify non-secret local state / usage
    const usageRes = await ctx.runProbe(ctx.binaryPath, ["usage"], ctx.programEnv, 6000);
    const usageOut = `${usageRes.stdout}\n${usageRes.stderr}`;
    if (usageRes.code === 0 && /quota|remaining|limit/i.test(usageOut)) {
      return { authStatus: "ready", discoveredModels: [...this.definition.models] };
    }
    if (/not\s+logged\s*in|sign\s*in|unauthenticated|login/i.test(usageOut)) {
      return { authStatus: "needs_login", discoveredModels: [...this.definition.models] };
    }
    let hasStateFile = false;
    if (ctx.home) {
      try {
        const st = await fs.stat(`${ctx.home}/.gemini/antigravity/antigravity_state.pbtxt`);
        hasStateFile = st.size > 0;
      } catch {
        hasStateFile = false;
      }
    }
    const isUnanswered = modelsRes.code === NO_ANSWER || usageRes.code === NO_ANSWER;
    return {
      authStatus: hasStateFile ? "ready" : isUnanswered ? "unknown" : "needs_login",
      discoveredModels: [...this.definition.models],
    };
  },
  buildSpawnArgs(input) {
    const cleanModel = (input.model ?? "").trim();
    const cleanWorkspace = (input.workspaceDir ?? "").trim();
    const cleanResume = (input.resumeSessionId ?? "").trim();
    const validImages = (input.imagePaths ?? []).filter((p) => p.trim().length > 0);
    const imageNote = formatImageAttachmentNote(validImages);
    // `--input-format text` reads the full prompt from stdin (avoiding E2BIG / Windows 8KB .cmd limits)
    const args: string[] = ["--input-format", "text", "--output-format", "stream-json"];
    if (cleanModel) {
      args.push("--model", cleanModel);
    }
    if (input.reasoningEffort && input.reasoningEffort !== "none") {
      args.push("--effort", input.reasoningEffort);
    }
    if (input.permissionMode === "auto") {
      args.push("--mode", "accept-edits");
    } else if (input.permissionMode !== "own") {
      // Non-interactive subprocess cannot prompt for HITL approval, so keep readonly & ask non-mutating
      args.push("--mode", "plan");
    }
    if (cleanResume) {
      args.push("--resume", cleanResume);
    }
    if (cleanWorkspace) {
      args.push("--add-dir", cleanWorkspace);
    }
    if (validImages.length > 0) {
      const targetImgDir =
        (input.imageDir ?? "").trim() || validImages[0].replace(/[/\\][^/\\]+$/, "");
      if (targetImgDir) {
        args.push("--add-dir", targetImgDir);
      }
    }
    return { binaryPath: input.binaryPath, args, stdinText: `${imageNote}${input.prompt}` };
  },
  parseStreamLine: parseAgyStreamLine,
};

const cliDrivers = new Map<string, CliAgentDriver>([
  [claudeDriver.definition.id, claudeDriver],
  [codexDriver.definition.id, codexDriver],
  [geminiDriver.definition.id, geminiDriver],
  [agyDriver.definition.id, agyDriver],
]);

export function registerCliAgentDriver(driver: CliAgentDriver): void {
  cliDrivers.set(driver.definition.id, driver);
  CLI_AGENT_DEFINITIONS[driver.definition.id] = driver.definition;
}

export function getCliAgentDriver(id: string): CliAgentDriver | undefined {
  return cliDrivers.get(id);
}

export function listCliAgentDrivers(): CliAgentDriver[] {
  return Array.from(cliDrivers.values());
}

export const CLI_AGENT_DEFINITIONS: Record<string, CliAgentDefinition> = Object.fromEntries(
  Array.from(cliDrivers.entries()).map(([id, d]) => [id, d.definition]),
);

export function parseCliBaseUrl(baseUrl: string): CliAgentId | null {
  const clean = (baseUrl || "").trim().toLowerCase();
  if (!clean.startsWith("cli://")) return null;
  for (const driver of cliDrivers.values()) {
    const base = driver.definition.baseUrl.toLowerCase();
    if (clean === base || clean.startsWith(`${base}/`)) {
      return driver.definition.id;
    }
  }
  return null;
}

/**
 * Probes live available models for a `cli://...` URL via its registered `CliAgentDriver`.
 * Passed as `cliModelProbe` to `fetchProviderModels()`.
 */
export async function probeCliModelsByBaseUrl(baseUrl: string): Promise<string[]> {
  const id = parseCliBaseUrl(baseUrl);
  if (!id) return [];
  const driver = cliDrivers.get(id);
  if (!driver) return [];
  const bin = await resolveCliBinaryPath(driver.definition.binaryName);
  if (!bin) {
    const acpBin = await resolveAcpBinaryPath(driver.definition.acp);
    if (acpBin && driver.definition.acp) {
      const acpRes = await probeAcpServer({
        key: driver.definition.id,
        binaryPath: acpBin,
        args: driver.definition.acp.args,
      });
      if (acpRes.models.length > 0) {
        return acpRes.models.map((m) => m.modelId);
      }
    }
    return [...driver.definition.models];
  }
  const programEnv = await userProgramEnv();
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return "";
    }
  })();
  const probe = await driver.probeAuthAndModels({
    binaryPath: bin,
    programEnv,
    home,
    runProbe: runCliProbe,
  });
  return probe.discoveredModels;
}

/**
 * Probes all registered local official subscription CLIs (`claude`, `codex`, `gemini`, `agy`, ...)
 * for version, login readiness, account label, and dynamically discovered models —
 * without ever reading or touching OAuth tokens or credential secrets.
 */
async function resolveAcpBinaryPath(acp?: CliAcpConfig): Promise<string | null> {
  return (await lookUpAcpBinary(acp)).path;
}

async function lookUpAcpBinary(acp?: CliAcpConfig): Promise<CliLookup> {
  let isKnown = true;
  for (const name of acp?.binaries ?? []) {
    const found = await lookUpCliBinary(name);
    if (found.path) return found;
    isKnown &&= found.isKnown;
  }
  return { path: null, isKnown };
}

/** `probeAcpServer` gives no reason for a failure, but only a timeout takes this long. */
const ACP_PROBE_TIMEOUT_MS = 10_000;

export async function detectInstalledCliAgents(): Promise<DetectedCliAgent[]> {
  const programEnv = await userProgramEnv();
  const home = (() => {
    try {
      return os.homedir();
    } catch {
      return "";
    }
  })();
  const drivers = listCliAgentDrivers();
  const results = await Promise.all(
    drivers.map(async (driver): Promise<DetectedCliAgent> => {
      const def = driver.definition;
      const [cliLookup, acpLookup] = await Promise.all([
        lookUpCliBinary(def.binaryName),
        lookUpAcpBinary(def.acp),
      ]);
      const [bin, acpBin] = [cliLookup.path, acpLookup.path];
      if (!bin && !acpBin) {
        return {
          id: def.id,
          providerId: def.providerId,
          baseUrl: def.baseUrl,
          defaultModel: def.defaultModel,
          label: def.label,
          labelZh: def.labelZh,
          installed: false,
          authStatus: cliLookup.isKnown && acpLookup.isKnown ? "not_installed" : "unknown",
          acpAdapterInstallCmd: def.acp?.adapterInstallCmd,
          discoveredModels: [...def.models],
          binaryPath: "",
          version: "",
          installCmd: def.installCmd,
          loginCmd: def.loginCmd,
        };
      }
      const primaryBin = bin || acpBin!;
      const startedAt = Date.now();
      const [cliVersion, probe] = await Promise.all([
        bin ? readCliVersion(bin, programEnv) : Promise.resolve(""),
        bin
          ? driver
              .probeAuthAndModels({
                binaryPath: bin,
                programEnv,
                home,
                runProbe: runCliProbe,
              })
              .then((res) => ({ ...res, acpVersion: "" }))
          : probeAcpServer({
              key: def.id,
              binaryPath: acpBin!,
              args: def.acp?.args ?? [],
            }, ACP_PROBE_TIMEOUT_MS).then((acpRes) => ({
              authStatus: (acpRes.ok
                ? "ready"
                : Date.now() - startedAt >= ACP_PROBE_TIMEOUT_MS
                  ? "unknown"
                  : "needs_login") as CliAuthStatus,
              accountLabel: undefined,
              discoveredModels:
                acpRes.models.length > 0
                  ? acpRes.models.map((m) => m.modelId)
                  : [...def.models],
              acpVersion: acpRes.version || "",
            })),
      ]);
      return {
        id: def.id,
        providerId: def.providerId,
        baseUrl: def.baseUrl,
        defaultModel: def.defaultModel,
        label: def.label,
        labelZh: def.labelZh,
        installed: true,
        authStatus: probe.authStatus,
        accountLabel: probe.accountLabel,
        transport: acpBin ? "acp" : "cli",
        acpAdapterInstallCmd: def.acp?.adapterInstallCmd,
        discoveredModels: probe.discoveredModels,
        binaryPath: primaryBin,
        version: cliVersion || probe.acpVersion,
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

  // The caller has already fitted the history to the context, so all of it goes in
  const prior = cleanHistory.slice(0, -1);
  const latest = cleanHistory[cleanHistory.length - 1];

  if (prior.length > 0) {
    const transcript = prior
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}:\n${m.content.trim()}`)
      .join("\n\n---\n\n");
    parts.push(`[Conversation History]\n${transcript}`);
  }

  parts.push(`[Current User Message]\n${latest.content.trim()}`);
  return parts.join("\n\n");
}

/** What a CLI's exit says about its answer: text that arrived before a crash is kept, but not as a finished one. */
export function cliExitOutcome(
  exitCode: number,
  content: string,
  sawStructuredEvent: boolean,
): "complete" | "incomplete" | "failed" {
  if (exitCode === 0) return "complete";
  return content.trim() && sawStructuredEvent ? "incomplete" : "failed";
}

/** The CLI session that has seen everything before the newest request, if there is one. */
export function resumableCliSession(session: Session, agent: CliAgentId): string | undefined {
  const covered = session.cliSyncedIds?.[agent];
  return covered && session.messages.at(-2)?.id === covered
    ? session.cliSessionIds?.[agent]
    : undefined;
}

/** The folder to start a CLI in. The app may only start programs inside the home folder. */
export function cliWorkingDir(workspaceDir: string | undefined, home: string): string | undefined {
  const norm = (p: string) => p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const dir = norm(workspaceDir ?? "");
  const root = norm(home);
  if (!dir || !root || dir.split("/").includes("..")) return undefined;
  const isWinDrive = /^[A-Za-z]:\//.test(dir) || /^[A-Za-z]:\//.test(root);
  const a = isWinDrive ? dir.toLowerCase() : dir;
  const b = isWinDrive ? root.toLowerCase() : root;
  return a === b || a.startsWith(`${b}/`) ? workspaceDir?.trim() : undefined;
}

export function buildCliSpawnArgs(
  params: CliSpawnBuildInput & { agent: CliAgentId },
): CliSpawnSpec {
  const driver = cliDrivers.get(params.agent);
  if (!driver) {
    throw new Error(`Unknown CLI agent driver: ${params.agent}`);
  }
  return driver.buildSpawnArgs(params);
}

export interface StreamCliBackendParams {
  agent: CliAgentId;
  modelId?: string;
  history: ChatMessage[];
  systemPrompt?: string;
  workspaceDir?: string;
  permissionMode?: CliPermission | (() => CliPermission);
  reasoningEffort?: ReasoningEffort;
  resumeSessionId?: string;
  onSessionId?: (sessionId: string) => void;
  onModelRefused?: (wanted: string, used: string) => void;
  signal?: AbortSignal;
  onDelta?: (delta: { content?: string; reasoning?: string }) => void;
  onToolEvent?: (ev: AcpNormalizedToolEvent) => void;
  onPlanUpdate?: (entries: Array<{ title: string; status: "pending" | "in_progress" | "done" }>) => void;
  onPermissionRequest?: (req: {
    toolName: string;
    summary: string;
    detail: string;
    riskLevel?: "normal" | "high";
    options: Array<{ id: string; label: string; kind?: string }>;
  }) => Promise<"allow-once" | "allow-session" | "deny">;
  onPermissionDenied?: (tools: string[]) => void;
}

function getTempDir(): string {
  const envTmp = (process.env.TMPDIR || process.env.TEMP || process.env.TMP || "").replace(
    /[\\/]+$/,
    "",
  );
  if (envTmp) return envTmp;
  return os.platform() === "win32" ? `${os.homedir()}\\AppData\\Local\\Temp` : "/tmp";
}

async function materializeLatestImages(
  history: ChatMessage[],
): Promise<{ dir: string | null; paths: string[] }> {
  const latestUser = [...history].reverse().find((m) => m.role === "user");
  const imgs = latestUser?.images ?? [];
  if (imgs.length === 0) return { dir: null, paths: [] };
  const baseRoot = process.dataDir ? `${process.dataDir}/tmp` : getTempDir();
  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const turnDir = `${baseRoot}/stoa-cli-turn-${nonce}`;
  try {
    await fs.mkdir(turnDir, { recursive: true });
  } catch {
    return { dir: null, paths: [] };
  }
  const written: string[] = [];
  for (let i = 0; i < imgs.length; i++) {
    const m = imgs[i].dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) continue;
    const ext = m[1].toLowerCase().replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "") || "png";
    const filePath = `${turnDir}/img-${i}.${ext}`;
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
  if (written.length === 0) {
    await fs.rmdir(turnDir).catch(() => undefined);
    return { dir: null, paths: [] };
  }
  return { dir: turnDir, paths: written };
}

/**
 * Executes a turn through any registered local CLI driver (`claude`, `codex`, `gemini`, `agy`, ...)
 * as a child process with native session resume and temporary image attachments.
 */
export async function streamCliBackend(
  params: StreamCliBackendParams,
): Promise<StreamChatResult> {
  const driver = cliDrivers.get(params.agent);
  if (!driver) {
    throw new Error(`Unknown CLI agent driver: ${params.agent}`);
  }
  const def = driver.definition;
  const [binaryPath, acpBinaryPath] = await Promise.all([
    resolveCliBinaryPath(def.binaryName),
    resolveAcpBinaryPath(def.acp),
  ]);
  if (!binaryPath && !acpBinaryPath) {
    throw new Error(
      `${def.label} not found on this machine. Install via \`${def.installCmd}\` and sign in with \`${def.loginCmd}\`.`,
    );
  }

  // Always mask secrets across all history turns and system prompt before invoking cloud-backed CLIs.
  const maskedHistory = params.history.map((m) => ({
    ...m,
    content: maskSecretsForCloud(m.content).text,
  }));
  const maskedSystemPrompt = params.systemPrompt
    ? maskSecretsForCloud(params.systemPrompt).text
    : undefined;

  const resolvePermissionMode = (): CliPermission =>
    typeof params.permissionMode === "function"
      ? params.permissionMode()
      : (params.permissionMode ?? "ask");

  // ACP-First: prefer persistent JSON-RPC 2.0 Agent Client Protocol (real-time tool events,
  // plans, native images, and bidirectional HITL permission prompts) whenever an ACP binary exists.
  if (acpBinaryPath && def.acp) {
    const cwd = cliWorkingDir(params.workspaceDir, os.homedir());
    const launch: AcpServerLaunchSpec = {
      key: def.id,
      binaryPath: acpBinaryPath,
      args: def.acp.args,
      cwd,
    };
    let acpHadSideEffect = false;
    let acpTempImageDir: string | null = null;
    let acpTempImagePaths: string[] = [];
    let acpClient: Awaited<ReturnType<typeof getOrCreateAcpClient>> | null = null;
    try {
      acpClient = await getOrCreateAcpClient(launch);
      return await acpClient.runPromptTurn({
        launch,
        buildPromptBlocks: async (resumed, caps) => {
          const latestTurn = maskedHistory[maskedHistory.length - 1];
          const baseText =
            resumed && latestTurn
              ? latestTurn.content.trim() || "Please inspect the attached image(s)."
              : buildCliConversationPrompt(maskedHistory, maskedSystemPrompt);
          const promptBlocks: AcpContentBlock[] = [];
          const supportsInlineImage = Boolean(caps?.promptCapabilities?.image);
          const latestUser = [...params.history].reverse().find((m) => m.role === "user");
          let imageNote = "";
          if (latestUser?.images && latestUser.images.length > 0) {
            if (supportsInlineImage) {
              for (const img of latestUser.images) {
                const m = img.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
                if (m?.[1] && m[2]) {
                  promptBlocks.push({ type: "image", mimeType: m[1], data: m[2] });
                }
              }
            } else {
              const materialized = await materializeLatestImages(params.history);
              acpTempImageDir = materialized.dir;
              acpTempImagePaths = materialized.paths;
              imageNote = formatImageAttachmentNote(materialized.paths);
            }
          }
          promptBlocks.push({ type: "text", text: `${imageNote}${baseText}` });
          return promptBlocks;
        },
        modelId: params.modelId || def.defaultModel,
        permissionMode: resolvePermissionMode,
        reasoningEffort: params.reasoningEffort,
        resumeSessionId: params.resumeSessionId,
        signal: params.signal,
        callbacks: {
          onDelta: (d) => {
            acpHadSideEffect = true;
            params.onDelta?.(d);
          },
          onToolEvent: (ev) => {
            acpHadSideEffect = true;
            params.onToolEvent?.(ev);
          },
          onPlanUpdate: (entries) => {
            acpHadSideEffect = true;
            params.onPlanUpdate?.(entries);
          },
          onSessionId: params.onSessionId,
          onOwnMode: (mode) => noteOwnMode(def.id, mode),
          onModel: (wanted, used) => {
            noteModel(def.providerId, wanted, used);
            if (used !== null) params.onModelRefused?.(wanted, used);
          },
          onPermissionRequest: params.onPermissionRequest
            ? (req) => {
                acpHadSideEffect = true;
                return params.onPermissionRequest!(req);
              }
            : undefined,
        },
      });
    } catch (acpErr) {
      if (params.signal?.aborted || acpHadSideEffect || !binaryPath) {
        throw acpErr;
      }
      // Close wedged/failed client before falling back to CLI pipe so it never poisons the pool
      acpClient?.close();
    } finally {
      for (const p of acpTempImagePaths) {
        await fs.unlink(p).catch(() => undefined);
      }
      if (acpTempImageDir) {
        await fs.rmdir(acpTempImageDir).catch(() => undefined);
      }
    }
  }

  if (!binaryPath) {
    throw new Error(
      `${def.label} not found on this machine. Install via \`${def.installCmd}\` and sign in with \`${def.loginCmd}\`.`,
    );
  }

  const programEnv = await userProgramEnv();
  const { dir: tempImageDir, paths: tempImagePaths } = await materializeLatestImages(params.history);

  const runOnce = (resumeId?: string): Promise<StreamChatResult> => {
    const useResume = Boolean(resumeId);
    const latestTurn = maskedHistory[maskedHistory.length - 1];
    const promptText =
      useResume && latestTurn
        ? latestTurn.content.trim() || "Please inspect the attached image(s)."
        : buildCliConversationPrompt(
            maskedHistory,
            def.supportsSystemPromptFlag ? undefined : maskedSystemPrompt,
          );
    const spec = driver.buildSpawnArgs({
      binaryPath,
      model: params.modelId || def.defaultModel,
      systemPrompt: def.supportsSystemPromptFlag && !useResume ? maskedSystemPrompt : undefined,
      prompt: promptText,
      workspaceDir: params.workspaceDir,
      permissionMode: resolvePermissionMode(),
      reasoningEffort: params.reasoningEffort,
      resumeSessionId: useResume ? resumeId : undefined,
      persistSession: Boolean(params.onSessionId),
      imagePaths: tempImagePaths,
      imageDir: tempImageDir ?? undefined,
    });

    const startedAt = Date.now();
    const isWin = detectPlatform() === "windows";
    const IDLE_TIMEOUT_MS = 5 * 60_000;
    const cwd = cliWorkingDir(params.workspaceDir, os.homedir());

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
      let hadEffect = false;
      const failure = (message: string) => Object.assign(new Error(message), { hadEffect });

      const child = isWin
        ? spawn(spec.binaryPath, spec.args, { lines: true, stdin: "pipe", cwd })
        : spawn(
            "/usr/bin/env",
            [...programEnv, spec.binaryPath, ...spec.args],
            { lines: true, stdin: "pipe", cwd },
          );

      let idleTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTimers = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = null;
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
          reject(failure(`${def.label} timed out (${reason})`));
        }
      };

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => failWithTimeout("5m idle"), IDLE_TIMEOUT_MS);
      };

      resetIdleTimer();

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

      let sawToolSinceLastText = false;
      let authoritativeFallback = "";
      let plainStdoutBuf = "";
      const deniedTools = new Set<string>();
      child.on("stdout", (line) => {
        if (settled) return;
        resetIdleTimer();
        const parsed = driver.parseStreamLine(line);
        if (parsed) {
          sawStructuredEvent = true;
          if (parsed.sessionId) {
            params.onSessionId?.(parsed.sessionId);
          }
          if (parsed.error) {
            streamError = parsed.error;
          }
          if (parsed.toolEvents) {
            sawToolSinceLastText = true;
            hadEffect = true;
            for (const ev of parsed.toolEvents) {
              params.onToolEvent?.(ev);
            }
          }
          if (parsed.permissionDenials) {
            for (const t of parsed.permissionDenials) deniedTools.add(t);
          }
          if (parsed.reasoningDelta) {
            hadEffect = true;
            streamedReasoning += parsed.reasoningDelta;
            params.onDelta?.({ reasoning: parsed.reasoningDelta });
          }
          if (parsed.contentDelta) {
            const sep =
              sawToolSinceLastText && streamedContent.length > 0 && !/\s$/.test(streamedContent)
                ? "\n\n"
                : "";
            sawToolSinceLastText = false;
            hadEffect = true;
            const piece = `${sep}${parsed.contentDelta}`;
            streamedContent += piece;
            params.onDelta?.({ content: piece });
          }
          if (parsed.finalContent) {
            if (parsed.authoritativeFinal) {
              authoritativeFallback = parsed.finalContent;
            } else if (finalFallbackChunks[finalFallbackChunks.length - 1] !== parsed.finalContent) {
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
        if (trimmed && !trimmed.startsWith("{") && plainStdoutBuf.length < 32_768) {
          plainStdoutBuf += `${line}\n`;
        }
      });

      child.on("stderr", (line) => {
        if (settled) return;
        resetIdleTimer();
        if (stderrBuf.length < 4000) {
          stderrBuf += `${line}\n`;
        }
      });

      child.on("exit", (res) => {
        clearTimers();
        params.signal?.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;

        const exitCode = res.code ?? -1;
        if (streamError) {
          reject(failure(`${def.label}: ${streamError}`));
          return;
        }
        const finalFallbackContent = (authoritativeFallback || finalFallbackChunks.join("\n\n")).trim();
        if (!streamedContent && finalFallbackContent) {
          streamedContent = finalFallbackContent;
          hadEffect = true;
          params.onDelta?.({ content: finalFallbackContent });
        } else if (exitCode === 0 && !sawStructuredEvent && !streamedContent && plainStdoutBuf.trim()) {
          streamedContent = plainStdoutBuf.trim();
          hadEffect = true;
          params.onDelta?.({ content: streamedContent });
        }
        if (deniedTools.size > 0) {
          params.onPermissionDenied?.(Array.from(deniedTools));
        }
        const outcome = cliExitOutcome(exitCode, streamedContent, sawStructuredEvent);
        if (outcome === "failed") {
          const detail =
            stderrBuf.trim().split("\n").slice(-3).join(" | ") ||
            (!sawStructuredEvent && plainStdoutBuf.trim()
              ? plainStdoutBuf.trim().split("\n").slice(-3).join(" | ").slice(0, 240)
              : "") ||
            `exit code ${exitCode}`;
          const loginHint =
            /auth|login|unauthorized|not logged in|api key|credential/i.test(detail)
              ? ` (Run \`${def.loginCmd}\` in Terminal first)`
              : "";
          reject(failure(`${def.label} failed: ${detail}${loginHint}`));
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
          finishReason: outcome === "complete" ? "stop" : undefined,
          incomplete: outcome === "incomplete" || undefined,
        });
      });

      try {
        if (spec.stdinText) {
          child.write(spec.stdinText);
        }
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
    if (params.resumeSessionId) {
      try {
        return await runOnce(params.resumeSessionId);
      } catch (err) {
        // Once it said or did something, a second run would do it again
        const hadEffect = Boolean((err as { hadEffect?: boolean } | null)?.hadEffect);
        if (params.signal?.aborted || hadEffect) throw err;
        return await runOnce(undefined);
      }
    }
    return await runOnce(undefined);
  } finally {
    for (const p of tempImagePaths) {
      await fs.unlink(p).catch(() => undefined);
    }
    if (tempImageDir) {
      await fs.rmdir(tempImageDir).catch(() => undefined);
    }
  }
}
