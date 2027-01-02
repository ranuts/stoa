import * as fs from "fs/promises";
import process, { spawn } from "process";
import { computed, signal, untracked } from "nsh";
import type { AcpContentBlock, AcpModeInfo, AcpNormalizedToolEvent } from "@stoa/core/protocol";
import {
  CliFolderError,
  CliModeError,
  ShutdownError,
  claimAcpClient,
  getOrCreateAcpClient,
  probeAcpServer,
  shutdownSignal,
  startProgram,
  type AcpServerLaunchSpec,
} from "./acp-client";
import {
  NO_ANSWER,
  parseAgyModelsOutput,
  parseAgyStreamLine,
  parseClaudeAuthStatusOutput,
  parseClaudeModelsOutput,
  parseClaudeOwnMode,
  parseClaudeStreamLine,
  parseCodexLoginStatusOutput,
  parseCodexModelsCache,
  parseCodexStreamLine,
  type CliAuthStatus,
  type CliModelInfo,
  type ParsedCliDelta,
} from "./cli-stream-parsers";
import type { StreamChatResult } from "./inference/client";

export {
  parseAgyModelsOutput,
  parseAgyStreamLine,
  parseClaudeAuthStatusOutput,
  parseClaudeModelsOutput,
  parseClaudeOwnMode,
  parseClaudeStreamLine,
  parseCodexLoginStatusOutput,
  parseCodexModelsCache,
  parseCodexStreamLine,
  type CliAuthStatus,
  type CliModelInfo,
  type ParsedCliDelta,
};
import { quickModels, type CloudProviderId, type CloudProviderPreset } from "./inference/cloud-presets";
import { friendlyModelName } from "./inference/model-names";
import { detectPlatform, nvmBinDirs, safeHomedir, userProgramEnv, userProgramPath } from "./platform";
import { maskSecretsForCloud } from "./secret-mask";
import type { ChatMessage, ReasoningEffort, Session, TurnMetrics } from "./types";

export type BuiltinCliAgentId = "claude" | "codex" | "agy";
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
  /** Its permission modes, until it tells them itself. */
  modes: string[];
  installCmd: string;
  loginCmd: string;
  /** True when the CLI accepts system prompt via a dedicated CLI flag instead of inlining into the prompt. */
  supportsSystemPromptFlag?: boolean;
  /** Optional Agent Client Protocol (ACP v1) stdio transport preferred over raw stream-json piping. */
  acp?: CliAcpConfig;
}

/** What the last scan found; null before the first one ends. Written by `store/cli-status.ts` only. */
export const detectedCliAgents = signal<DetectedCliAgent[] | null>(null);
/** Reactive map of CLI providerIds (`claude-cli`/`codex-cli`/`agy-cli`) that are installed & logged in. */
export const readyCliProviderIds = computed<Record<string, boolean>>(() =>
  Object.fromEntries(
    (detectedCliAgents() ?? []).map((c) => [c.providerId, c.installed && c.authStatus === "ready"]),
  ),
);
/** The permission mode each program is configured with, by agent, as far as it told. */
export const cliOwnModes = signal<Partial<Record<CliAgentId, string>>>({});

/** The modes each program said it has. */
export const cliOfferedModes = signal<Partial<Record<CliAgentId, readonly AcpModeInfo[]>>>({});

/** How a CLI's permissions stand: `picked` is null while its own setting decides. */
export interface CliPermissionState {
  id: CliAgentId;
  name: string;
  picked: string | null;
  own: string;
  modes: string[];
  /** Without its adapter it cannot ask here. */
  canAsk: boolean;
}

export function cliPermissionState(id: CliAgentId, picked: string | undefined): CliPermissionState | null {
  const def = CLI_AGENT_DEFINITIONS[id];
  if (!def) return null;
  const found = (detectedCliAgents() ?? []).find((c) => c.id === id);
  return {
    id,
    name: def.label.replace(/ CLI\b.*$/, ""),
    picked: picked ?? null,
    own: cliOwnModes()[id] ?? "",
    modes: cliOfferedModes()[id]?.map((m) => m.id) ?? def.modes,
    canAsk: found?.transport !== "cli",
  };
}

/** What each CLI calls the mode in which it changes nothing. */
const LOOK_ONLY_MODES = new Set(["plan", "read-only"]);

export function cliOnlyLooks(id: CliAgentId, picked: string | undefined): boolean {
  const state = cliPermissionState(id, picked);
  return LOOK_ONLY_MODES.has(state?.picked ?? state?.own ?? "");
}

/** The command that signs in to the program behind a `cli://` address. */
export function cliLoginCommand(baseUrl: string): string | undefined {
  const agent = parseCliBaseUrl(baseUrl);
  return agent ? CLI_AGENT_DEFINITIONS[agent].loginCmd : undefined;
}

/** The mode in which the program changes nothing. */
export const lookOnlyMode = (id: CliAgentId): string | undefined =>
  CLI_AGENT_DEFINITIONS[id].modes.find((m) => LOOK_ONLY_MODES.has(m));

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
  /** Undefined runs it as its user configured it. */
  mode?: string;
  reasoningEffort?: ReasoningEffort;
  resumeSessionId?: string;
  persistSession?: boolean;
  imagePaths?: string[];
  /** Private per-turn directory containing materialized images (never system `/tmp`). */
  imageDir?: string;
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
    const home = safeHomedir();
    const candidates = [
      ...(home
        ? [
            `${home}/.local/bin/${binaryName}`,
            `${home}/.npm-global/bin/${binaryName}`,
            `${home}/.bun/bin/${binaryName}`,
          ]
        : []),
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
        // Claude's --verbose init JSON routinely exceeds 16 KB before emitting control_response
        if (stdout.length < 262_144) stdout += `${line}\n`;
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
    modes: ["default", "acceptEdits", "plan", "auto", "bypassPermissions"],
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
    const res = await ctx.runProbe(ctx.binaryPath, ["auth", "status"], ctx.programEnv, 8000);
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
    if (input.mode) args.push("--permission-mode", input.mode);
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

/** `codex exec` takes a sandbox where the adapter takes a mode; one it does not know stays the tightest. */
const CODEX_SANDBOXES: Record<string, string> = {
  auto: "workspace-write",
  "full-access": "danger-full-access",
};

/** Without the flag Codex uses the sandbox the user configured. */
const codexSandboxArgs = (mode: string | undefined): string[] =>
  mode ? ["-s", CODEX_SANDBOXES[mode] ?? "read-only"] : [];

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
    modes: ["read-only", "auto", "full-access"],
    installCmd: "npm install -g @openai/codex",
    loginCmd: "codex login",
    acp: {
      binaries: ["codex-acp"],
      args: [],
      adapterInstallCmd: "bun add -g @zed-industries/codex-acp",
    },
  },
  async probeAuthAndModels(ctx) {
    const res = await ctx.runProbe(ctx.binaryPath, ["login", "status"], ctx.programEnv, 8000);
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
          ...codexSandboxArgs(input.mode),
        ]
      : [
          "exec",
          "--json",
          ...(input.persistSession ? [] : ["--ephemeral"]),
          "--skip-git-repo-check",
          ...codexSandboxArgs(input.mode),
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
    modes: ["default", "accept-edits", "auto", "plan"],
    installCmd: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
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
    // It takes no other mode here, only warns, and then runs in Auto. Nobody can be asked anyway.
    const takesMode = input.mode === "accept-edits" || input.mode === "auto";
    if (input.mode) args.push("--mode", takesMode ? input.mode : "plan");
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
  [agyDriver.definition.id, agyDriver],
]);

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
  const home = safeHomedir();
  const probe = await driver.probeAuthAndModels({
    binaryPath: bin,
    programEnv,
    home,
    runProbe: runCliProbe,
  });
  return probe.discoveredModels;
}

/**
 * Probes all registered local official subscription CLIs (`claude`, `codex`, `agy`, ...)
 * for version, login readiness, account label, and dynamically discovered models —
 * without ever reading or touching OAuth tokens or credential secrets.
 */
async function resolveAcpBinaryPath(acp?: CliAcpConfig, find = lookUpCliBinary): Promise<string | null> {
  return (await lookUpAcpBinary(acp, find)).path;
}

async function lookUpAcpBinary(acp?: CliAcpConfig, find = lookUpCliBinary): Promise<CliLookup> {
  let isKnown = true;
  for (const name of acp?.binaries ?? []) {
    const found = await find(name);
    if (found.path) return found;
    isKnown &&= found.isKnown;
  }
  return { path: null, isKnown };
}

/** `probeAcpServer` gives no reason for a failure, but only a timeout takes this long. */
const ACP_PROBE_TIMEOUT_MS = 10_000;

export async function detectInstalledCliAgents(): Promise<DetectedCliAgent[]> {
  const programEnv = await userProgramEnv();
  const home = safeHomedir();
  const drivers = listCliAgentDrivers();
  const results = await Promise.all(
    drivers.map(async (driver): Promise<DetectedCliAgent> => {
      const def = driver.definition;
      const sameBinaryAsAcp =
        def.acp && def.acp.binaries.length === 1 && def.acp.binaries[0] === def.binaryName;
      const cliLookup = await lookUpCliBinary(def.binaryName);
      const acpLookup = sameBinaryAsAcp ? cliLookup : await lookUpAcpBinary(def.acp);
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
  return cliSessionAfter(session, agent, session.messages.at(-2)?.id);
}

/** As `resumableCliSession`, before the question is in the thread. */
export function cliSessionForNext(session: Session, agent: CliAgentId): string | undefined {
  return cliSessionAfter(session, agent, session.messages.at(-1)?.id);
}

function cliSessionAfter(session: Session, agent: CliAgentId, lastId: string | undefined): string | undefined {
  const covered = session.cliSyncedIds?.[agent];
  return covered && lastId === covered ? session.cliSessionIds?.[agent] : undefined;
}

/** The app may only read files and start programs inside the home folder. */
export function isInsideHome(folder: string, home: string): boolean {
  const norm = (p: string) => p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const dir = norm(folder);
  const root = norm(home);
  if (!dir || !root || dir.split("/").includes("..")) return false;
  const isWinDrive = /^[A-Za-z]:\//.test(dir) || /^[A-Za-z]:\//.test(root);
  const a = isWinDrive ? dir.toLowerCase() : dir;
  const b = isWinDrive ? root.toLowerCase() : root;
  return a === b || a.startsWith(`${b}/`);
}

/** The folder to start a CLI in; without a project it is up to the CLI. */
export function cliWorkingDir(workspaceDir: string | undefined, home: string): string | undefined {
  const dir = workspaceDir?.trim();
  if (dir && !isInsideHome(dir, home)) throw new CliFolderError(`${dir} is outside the home folder`);
  return dir || undefined;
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

/** How to start a CLI's adapter; null when it is not installed. */
export async function acpSpecOf(agent: CliAgentId, cwd?: string): Promise<AcpServerLaunchSpec | null> {
  const acp = cliDrivers.get(agent)?.definition.acp;
  const binaryPath = await resolveAcpBinaryPath(acp);
  return acp && binaryPath ? { key: agent, binaryPath, args: acp.args, cwd } : null;
}

/** Starts a CLI and opens the session of the next question while that is still being typed. */
export async function prepareCli(agent: CliAgentId, workspaceDir?: string, resumeSessionId?: string): Promise<void> {
  const cwd = cliWorkingDir(workspaceDir, safeHomedir());
  const spec = await acpSpecOf(agent, cwd);
  if (!spec) return;
  const client = await getOrCreateAcpClient(spec);
  await client.prepareSession(cwd || safeHomedir() || "/", resumeSessionId);
}

export interface StreamCliBackendParams {
  agent: CliAgentId;
  modelId?: string;
  history: ChatMessage[];
  systemPrompt?: string;
  workspaceDir?: string;
  /** The mode picked for the program; undefined runs it as its user configured it. */
  mode?: () => string | undefined;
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
  if (detectPlatform() === "windows") {
    const home = safeHomedir();
    return home ? `${home}\\AppData\\Local\\Temp` : "C:\\Windows\\Temp";
  }
  return "/tmp";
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
    await fs.mkdir(turnDir, { recursive: true, mode: 0o700 });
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

/** How programs are found and started; tests have none. */
const thisHost = { find: lookUpCliBinary, start: startProgram };

/**
 * Executes a turn through any registered local CLI driver (`claude`, `codex`, `agy`, ...)
 * as a child process with native session resume and temporary image attachments.
 * Ends when the user stops it, and with `ShutdownError` when the app does.
 */
export async function streamCliBackend(params: StreamCliBackendParams, host = thisHost): Promise<StreamChatResult> {
  const stop = new AbortController();
  const signals = [shutdownSignal(), ...(params.signal ? [params.signal] : [])];
  const onStop = () => stop.abort();
  for (const signal of signals) {
    if (signal.aborted) onStop();
    signal.addEventListener("abort", onStop, { once: true });
  }
  try {
    return await runCliTurn({ ...params, signal: stop.signal }, host);
  } catch (err) {
    throw signals[0].aborted && !params.signal?.aborted ? new ShutdownError() : err;
  } finally {
    for (const signal of signals) signal.removeEventListener("abort", onStop);
  }
}

async function runCliTurn(params: StreamCliBackendParams, host: typeof thisHost): Promise<StreamChatResult> {
  const driver = cliDrivers.get(params.agent);
  if (!driver) {
    throw new Error(`Unknown CLI agent driver: ${params.agent}`);
  }
  // Enforce the home-folder boundary before probing or starting any CLI binary.
  const cwd = cliWorkingDir(params.workspaceDir, safeHomedir());
  const def = driver.definition;
  const [binaryPath, acpBinaryPath] = await Promise.all([
    host.find(def.binaryName).then((found) => found.path),
    resolveAcpBinaryPath(def.acp, host.find),
  ]);
  if (params.signal?.aborted) throw new Error("Request aborted");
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

  // ACP-First: prefer persistent JSON-RPC 2.0 Agent Client Protocol (real-time tool events,
  // plans, native images, and bidirectional HITL permission prompts) whenever an ACP binary exists.
  if (acpBinaryPath && def.acp) {
    const launch: AcpServerLaunchSpec = {
      key: def.id,
      binaryPath: acpBinaryPath,
      args: def.acp.args,
      cwd,
    };
    let acpHadSideEffect = false;
    let acpTempImageDir: string | null = null;
    let acpTempImagePaths: string[] = [];
    let acpClient: Awaited<ReturnType<typeof claimAcpClient>> | null = null;
    try {
      acpClient = await claimAcpClient(launch, params.resumeSessionId, host.start);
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
        mode: () => params.mode?.(),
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
          onModes: (offered, own) => {
            noteOwnMode(def.id, own ?? "");
            if (offered.length > 0) cliOfferedModes.update((prev) => ({ ...prev, [def.id]: offered }));
          },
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
      if (params.signal?.aborted || acpHadSideEffect || acpErr instanceof CliModeError || !binaryPath) {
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
      mode: params.mode?.(),
      reasoningEffort: params.reasoningEffort,
      resumeSessionId: useResume ? resumeId : undefined,
      persistSession: Boolean(params.onSessionId),
      imagePaths: tempImagePaths,
      imageDir: tempImageDir ?? undefined,
    });

    const startedAt = Date.now();
    const IDLE_TIMEOUT_MS = 5 * 60_000;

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

      const child = host.start({ binaryPath: spec.binaryPath, args: spec.args, cwd }, programEnv);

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
        // Only extend idle timer while stderr is bounded; noisy retry loops should still hit the watchdog
        if (stderrBuf.length < 4000) {
          resetIdleTimer();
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
        } else if (
          finalFallbackContent &&
          streamedContent &&
          !streamedContent.includes(finalFallbackContent) &&
          finalFallbackContent.length > streamedContent.length
        ) {
          const suffix = finalFallbackContent.startsWith(streamedContent)
            ? finalFallbackContent.slice(streamedContent.length)
            : `\n\n${finalFallbackContent}`;
          streamedContent += suffix;
          hadEffect = true;
          params.onDelta?.({ content: suffix });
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
