import { type ChildProcess, spawn } from "process";
import pkg from "../package.json";
import {
  findModelOption,
  configValues,
  findThoughtLevelOption,
  isAcpRpcNotification,
  isAcpRpcRequest,
  isAcpRpcResponse,
  matchAcpThoughtLevelOption,
  normalizeAcpSessionUpdate,
  selectAcpPermissionOption,
  type AcpAgentCapabilities,
  type AcpConfigOption,
  type AcpContentBlock,
  type AcpInitializeResult,
  type AcpModeInfo,
  type AcpModelInfo,
  type AcpNormalizedToolEvent,
  type AcpPermissionRequestParams,
  type AcpPromptResult,
  type AcpSessionInfo,
  type AcpSessionNewResult,
} from "@stoa/core/protocol";
import { assessToolRisk } from "./harness/hitl";
import type { StreamChatResult } from "./inference/client";
import { detectPlatform, safeHomedir, userProgramEnv } from "./platform";
import type { ReasoningEffort, TurnMetrics } from "./types";

export interface AcpServerLaunchSpec {
  /** Stable pool key (e.g. `agy`, `claude`, `codex`). */
  key: string;
  binaryPath: string;
  args: string[];
  cwd?: string;
}

export interface AcpTurnCallbacks {
  onDelta?: (patch: { content?: string; reasoning?: string }) => void;
  onToolEvent?: (ev: AcpNormalizedToolEvent) => void;
  onPlanUpdate?: (entries: Array<{ title: string; status: "pending" | "in_progress" | "done" }>) => void;
  onSessionId?: (sessionId: string) => void;
  /** What the program offers, and the mode its user configured. */
  onModes?: (offered: readonly AcpModeInfo[], own: string | undefined) => void;
  /** `used` is null when the wanted model answers, else the one that does; empty when the agent does not say. */
  onModel?: (wanted: string, used: string | null) => void;
  onPermissionRequest?: (req: {
    toolName: string;
    summary: string;
    detail: string;
    riskLevel?: "normal" | "high";
    options: Array<{ id: string; label: string; kind?: string }>;
  }) => Promise<"allow-once" | "allow-session" | "deny">;
}

export interface AcpPromptTurnInput {
  launch: AcpServerLaunchSpec;
  /** Lazily builds prompt blocks AFTER session resume status is known so fallback never drops history. */
  buildPromptBlocks: (resumed: boolean, caps?: AcpAgentCapabilities) => Promise<AcpContentBlock[]> | AcpContentBlock[];
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  /** The mode picked for this program; undefined leaves it in the one its user configured. */
  mode: () => string | undefined;
  resumeSessionId?: string;
  signal?: AbortSignal;
  callbacks: AcpTurnCallbacks;
}

interface PendingRpc {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const POOL_IDLE_TTL_MS = 10 * 60_000;
const RPC_DEFAULT_TIMEOUT_MS = 30_000;
const PROMPT_IDLE_TIMEOUT_MS = 5 * 60_000;
const CANCEL_GRACE_MS = 2500;
const OWN_MODE_TTL_MS = 60_000;
/** A session opened ahead has the settings of that moment, so an old one is not used. */
const SPARE_SESSION_TTL_MS = 5 * 60_000;
const OWN_MODE_TIMEOUT_MS = 10_000;
/** Reading a long conversation from disk. */
const REPLAY_TIMEOUT_MS = 60_000;
interface OpenedSession {
  session: AcpSessionNewResult;
  resumed: boolean;
}

/** What the client uses of a process. */
export type AgentProcess = Pick<ChildProcess, "on" | "write" | "end" | "kill">;

/** Starts a program that is written to and answers in lines. */
export function startProgram(spec: Omit<AcpServerLaunchSpec, "key">, programEnv: string[]): AgentProcess {
  const options = { lines: true, stdin: "pipe", cwd: spec.cwd } as const;
  return detectPlatform() === "windows"
    ? spawn(spec.binaryPath, spec.args, options)
    : spawn("/usr/bin/env", [...programEnv, spec.binaryPath, ...spec.args], options);
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("Request aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Request aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

interface AskedToolCall {
  name?: string;
  title?: string;
  kind?: string;
  rawInput?: unknown;
}

/** The shell command an agent asks about, or null. Claude Code sends no tool name, only the command as the title. */
function shellCommandOf(call: AskedToolCall | undefined): string | null {
  const input = call?.rawInput;
  const fields = input && typeof input === "object" ? (input as { command?: unknown; cmd?: unknown }) : {};
  const command = fields.command ?? fields.cmd;
  if (typeof command === "string") return command;
  if (Array.isArray(command)) {
    const words = command.map(String);
    const isShellCode = /^(?:.*\/)?(?:ba|z|da|k|fi)?sh$/.test(words[0] ?? "") && /^-\w*c$/.test(words[1] ?? "");
    return (isShellCode && words[2]) || words.join(" ");
  }
  const isShell = call?.kind === "execute" || /command|bash|shell|exec/i.test(call?.name ?? "");
  return isShell ? (call?.title ?? "") : null;
}

/** The program would run with other permissions than the user sees, so it must not run at all. */
export class CliModeError extends Error {}

/** A CLI cannot be started in the project folder of the thread. */
export class CliFolderError extends Error {}

/** The app ended the reply itself, so nothing else may answer in its place. */
export class ShutdownError extends Error {
  constructor() {
    super("Stoa was closed before the answer was done");
  }
}

/**
 * Persistent JSON-RPC 2.0 over stdio client for any Agent Client Protocol (ACP v1) server
 * (`agy acp`, `claude-agent-acp`, `codex-acp`, `opencode acp`, etc.).
 */
export class AcpClient {
  private readonly child: AgentProcess;
  private readonly pending = new Map<number, PendingRpc>();
  private nextId = 1;
  private closed = false;
  private stderrBuf = "";
  private activeSessionId: string | null = null;
  private activeCallbacks: AcpTurnCallbacks | null = null;
  private activeTurnTouch: (() => void) | null = null;
  private activeTurnUsage: { promptTokens?: number; outputTokens?: number } = {};
  private idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private initPromise: Promise<AcpInitializeResult> | null = null;
  private turnChain: Promise<unknown> = Promise.resolve();
  private lastKnownModes: AcpModeInfo[] | undefined;
  /** The mode the user's own settings give a new session; the client serves one folder. */
  private ownMode: { id: string | undefined; at: number } | null = null;
  private ownThoughtLevel: string | undefined;
  /** By session, the mode in effect: an agent may run another one than it was asked for. */
  private readonly sessionModes = new Map<string, string>();
  private pendingAsks = 0;
  /** Gets the messages of an old conversation while that is read. */
  private replay: ((update: Record<string, unknown>) => void) | null = null;
  private modeChange: Promise<void> = Promise.resolve();
  private lastKnownConfigOptions: AcpConfigOption[] | undefined;
  private readonly onDispose?: () => void;

  /** Sessions being opened ahead of a turn, by the id they resume; "" is a new one. */
  private readonly sessionsAhead = new Map<string, { at: number; opening: Promise<OpenedSession> }>();

  public initialized: AcpInitializeResult | null = null;
  public readonly knownSessions = new Map<string, AcpSessionNewResult>();

  constructor(
    spec: AcpServerLaunchSpec,
    programEnv: string[],
    onDispose?: () => void,
    child: AgentProcess = startProgram({ ...spec, cwd: spec.cwd || safeHomedir() || undefined }, programEnv),
  ) {
    this.onDispose = onDispose;
    this.child = child;

    this.child.on("stdout", (line) => this.handleStdoutLine(line));
    this.child.on("stderr", (line) => {
      if (this.stderrBuf.length < 4000) this.stderrBuf += `${line}\n`;
    });
    this.child.on("exit", (res) => {
      this.handleProcessExit(res.code ?? -1);
    });
    this.armIdleClose();
  }

  private isClaimed = false;

  /** Reserves the client for one turn, which `runPromptTurn` ends. */
  claim(): boolean {
    if (this.closed || this.isClaimed) return false;
    this.isClaimed = true;
    return true;
  }

  get isBusy(): boolean {
    return this.isClaimed;
  }

  get isAlive(): boolean {
    return !this.closed;
  }

  get capabilities(): AcpAgentCapabilities | undefined {
    return this.initialized?.agentCapabilities;
  }

  private armIdleClose(): void {
    if (this.idleCloseTimer) clearTimeout(this.idleCloseTimer);
    if (this.closed) return;
    this.idleCloseTimer = setTimeout(() => {
      if (this.pending.size === 0 && !this.activeCallbacks && !this.isClaimed) {
        this.close();
      } else {
        this.armIdleClose();
      }
    }, POOL_IDLE_TTL_MS);
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (this.closed) throw new Error("ACP connection closed");
    this.child.write(`${JSON.stringify(payload)}\n`);
  }

  private request<T extends Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    /** Null for a request that may take as long as it needs. */
    timeoutMs: number | null = RPC_DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("ACP connection closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`ACP ${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
            }, timeoutMs);
      this.pending.set(id, {
        resolve: (res) => resolve(res as T),
        reject,
        timer,
      });
      try {
        this.sendRaw({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      this.sendRaw({ jsonrpc: "2.0", method, params });
    } catch {
      // ignore if process already exited
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (isAcpRpcResponse(parsed)) {
      const id = Number(parsed.id);
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (parsed.error) {
        entry.reject(new Error(parsed.error.message || `ACP error ${parsed.error.code}`));
      } else {
        entry.resolve(parsed.result ?? {});
      }
      return;
    }

    if (isAcpRpcNotification(parsed)) {
      if (parsed.method === "session/update" && parsed.params) {
        this.activeTurnTouch?.();
        const sid = typeof parsed.params.sessionId === "string" ? parsed.params.sessionId : "";
        const update = parsed.params.update;
        if (!update || typeof update !== "object") return;
        const updObj = update as Record<string, unknown>;
        if (this.replay) {
          this.replay(updObj);
          return;
        }
        if (updObj.sessionUpdate === "current_mode_update" && typeof updObj.currentModeId === "string") {
          this.sessionModes.set(sid, updObj.currentModeId);
        }
        if (this.activeSessionId && sid && sid !== this.activeSessionId) return;
        if (
          updObj.sessionUpdate === "config_option_update" &&
          Array.isArray(updObj.configOptions)
        ) {
          const options = updObj.configOptions as AcpConfigOption[];
          this.lastKnownConfigOptions = options;
          const session = this.knownSessions.get(sid);
          if (session) session.configOptions = options;
        }
        const normalized = normalizeAcpSessionUpdate(updObj);
        if (!normalized) return;
        if (normalized.kind === "content") {
          this.activeCallbacks?.onDelta?.({ content: normalized.text });
        } else if (normalized.kind === "reasoning") {
          this.activeCallbacks?.onDelta?.({ reasoning: normalized.text });
        } else if (normalized.kind === "tool") {
          this.activeCallbacks?.onToolEvent?.(normalized.tool);
        } else if (normalized.kind === "plan") {
          this.activeCallbacks?.onPlanUpdate?.(normalized.entries);
        } else if (normalized.kind === "usage") {
          if (typeof normalized.promptTokens === "number") {
            this.activeTurnUsage.promptTokens = normalized.promptTokens;
          }
          if (typeof normalized.outputTokens === "number") {
            this.activeTurnUsage.outputTokens = normalized.outputTokens;
          }
        }
      }
      return;
    }

    if (isAcpRpcRequest(parsed)) {
      void this.handleServerRequest(parsed.id, parsed.method, parsed.params ?? {});
    }
  }

  private async handleServerRequest(
    id: number | string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (method === "session/request_permission") {
      this.activeTurnTouch?.();
      const req = params as unknown as AcpPermissionRequestParams;
      const options = Array.isArray(req.options) ? req.options : [];
      const rawToolObj = req.toolCall as AskedToolCall | undefined;
      const toolName = String(
        rawToolObj?.name ?? rawToolObj?.title ?? rawToolObj?.kind ?? "Agent action",
      );
      const summary = String(rawToolObj?.title ?? toolName);
      const detail =
        rawToolObj?.rawInput !== undefined
          ? (() => {
              try {
                return JSON.stringify(rawToolObj.rawInput, null, 2);
              } catch {
                return String(rawToolObj.rawInput);
              }
            })()
          : summary;
      const command = shellCommandOf(rawToolObj);
      const toolRisk = assessToolRisk(toolName, detail);
      // Another tool can have a field called `command` too, so its name counts as well
      const risk =
        command === null || toolRisk.level === "high"
          ? toolRisk
          : assessToolRisk("run_shell", JSON.stringify({ command }));

      let decision: "allow-once" | "allow-session" | "deny";
      if (this.activeCallbacks?.onPermissionRequest) {
        this.pendingAsks++;
        try {
          decision = await this.activeCallbacks.onPermissionRequest({
            toolName,
            summary,
            detail,
            riskLevel: risk.level,
            options: options.map((o) => ({
              id: o.optionId,
              label: o.name || o.kind || o.optionId,
              kind: o.kind,
            })),
          });
        } catch {
          decision = "deny";
        } finally {
          this.pendingAsks--;
          this.activeTurnTouch?.();
        }
      } else {
        decision = "deny";
      }
      const optionId = selectAcpPermissionOption(options, decision);
      try {
        this.sendRaw({
          jsonrpc: "2.0",
          id,
          result: {
            outcome: optionId
              ? { outcome: "selected", optionId }
              : { outcome: "cancelled" },
          },
        });
      } catch {
        // ignore if already closed
      }
      return;
    }

    try {
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unsupported client method: ${method}` },
      });
    } catch {
      // ignore
    }
  }

  private handleProcessExit(code: number): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
    const detail = this.stderrBuf.trim().split("\n").slice(-3).join(" | ") || `exit code ${code}`;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`ACP server exited unexpectedly: ${detail}`));
    }
    this.pending.clear();
    this.onDispose?.();
  }

  initialize(): Promise<AcpInitializeResult> {
    if (this.initialized) return Promise.resolve(this.initialized);
    if (!this.initPromise) {
      this.initPromise = this.request<Record<string, unknown>>("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "stoa", version: pkg.version },
      })
        .then((res) => {
          this.initialized = res as unknown as AcpInitializeResult;
          return this.initialized;
        })
        .catch((err) => {
          this.initPromise = null;
          throw err;
        });
    }
    return this.initPromise;
  }

  private get canLoad(): boolean {
    return Boolean(this.capabilities?.loadSession || this.capabilities?.sessionCapabilities?.load);
  }

  /** The conversations the program has had, newest first; null when it cannot list them or open them again. */
  async listSessions(): Promise<AcpSessionInfo[] | null> {
    await this.initialize();
    if (!this.capabilities?.sessionCapabilities?.list || !this.canLoad) return null;
    const { sessions } = await this.request<{ sessions?: unknown }>("session/list", {});
    return (Array.isArray(sessions) ? sessions : []).filter(
      (s): s is AcpSessionInfo => typeof s?.sessionId === "string" && typeof s?.cwd === "string",
    );
  }

  /** Reads an old conversation, message by message. The client can do nothing else meanwhile. */
  async replaySession(sessionId: string, cwd: string, onUpdate: (update: Record<string, unknown>) => void): Promise<void> {
    await this.initialize();
    this.replay = onUpdate;
    try {
      await this.request("session/load", { sessionId, cwd, mcpServers: [] }, REPLAY_TIMEOUT_MS);
    } finally {
      this.replay = null;
    }
  }

  /** Opens the session of a turn that is likely to come, so that the turn does not wait for it. */
  async prepareSession(cwd: string, resumeSessionId = ""): Promise<void> {
    await this.initialize();
    this.armIdleClose();
    if (this.knownSessions.has(resumeSessionId)) return;
    const ahead = this.sessionsAhead.get(resumeSessionId);
    if (ahead && Date.now() - ahead.at < SPARE_SESSION_TTL_MS) return;
    if (ahead) this.discardSpare(ahead.opening);
    const opening = this.openSession(cwd, resumeSessionId || undefined);
    this.sessionsAhead.delete(resumeSessionId);
    while (this.sessionsAhead.size >= 3) {
      const oldestKey = this.sessionsAhead.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.sessionsAhead.get(oldestKey);
      this.sessionsAhead.delete(oldestKey);
      if (oldest) this.discardSpare(oldest.opening);
    }
    this.sessionsAhead.set(resumeSessionId, { at: Date.now(), opening });
    try {
      await opening;
    } catch {
      // The turn opens its own and says what went wrong
      if (this.sessionsAhead.get(resumeSessionId)?.opening === opening) this.sessionsAhead.delete(resumeSessionId);
    }
  }

  async ensureSession(cwd: string, resumeSessionId?: string): Promise<OpenedSession> {
    const key = resumeSessionId ?? "";
    const ahead = this.sessionsAhead.get(key);
    // Each is for one conversation
    this.sessionsAhead.delete(key);
    if (ahead && Date.now() - ahead.at < SPARE_SESSION_TTL_MS) {
      const opened = await ahead.opening.catch(() => null);
      if (opened) return opened;
    } else if (ahead) this.discardSpare(ahead.opening);
    return this.openSession(cwd, resumeSessionId);
  }

  /** Closes a new session that nobody used; a resumed one belongs to its conversation. */
  private discardSpare(opening: Promise<OpenedSession>): void {
    if (!this.capabilities?.sessionCapabilities?.close) return;
    void opening
      .then(async ({ session, resumed }) => {
        if (resumed) return;
        this.knownSessions.delete(session.sessionId);
        await this.request("session/close", { sessionId: session.sessionId });
      })
      .catch(() => undefined);
  }

  private async openSession(cwd: string, resumeSessionId?: string): Promise<OpenedSession> {
    if (resumeSessionId && this.knownSessions.has(resumeSessionId)) {
      return { session: this.knownSessions.get(resumeSessionId)!, resumed: true };
    }
    if (resumeSessionId && this.canLoad) {
      try {
        const res = (await this.request(
          "session/load",
          {
            sessionId: resumeSessionId,
            cwd,
            mcpServers: [],
          },
          REPLAY_TIMEOUT_MS,
        )) as unknown as Partial<AcpSessionNewResult>;
        const modes = res.modes ?? (this.lastKnownModes ? { availableModes: this.lastKnownModes } : undefined);
        // What another session is set to says nothing about this one
        const configOptions =
          res.configOptions ??
          this.lastKnownConfigOptions?.map((o) => ({ ...o, currentValue: undefined }));
        if (modes?.availableModes) this.lastKnownModes = modes.availableModes;
        if (configOptions) this.lastKnownConfigOptions = configOptions;
        const loaded: AcpSessionNewResult = {
          ...res,
          sessionId: resumeSessionId,
          modes,
          configOptions,
        };
        this.knownSessions.set(resumeSessionId, loaded);
        return { session: loaded, resumed: true };
      } catch (loadErr) {
        // If session/load timed out, the stdio pipe may still be replaying old history — tear down cleanly
        if (loadErr instanceof Error && /timed out/i.test(loadErr.message)) {
          this.close();
          throw loadErr;
        }
        // Session expired or belongs to another daemon — fall through to fresh session/new
      }
    }
    const created = (await this.request("session/new", {
      cwd,
      mcpServers: [],
    })) as unknown as AcpSessionNewResult;
    if (!created.sessionId) {
      throw new Error("ACP session/new returned no sessionId");
    }
    if (created.modes?.availableModes) this.lastKnownModes = created.modes.availableModes;
    if (created.configOptions) this.lastKnownConfigOptions = created.configOptions;
    this.noteOwnSettings(created);
    this.knownSessions.set(created.sessionId, created);
    return { session: created, resumed: false };
  }

  /**
   * A loaded session starts in the mode it was last used in, which Stoa may have set. Only a new
   * session tells what the user configured, so one is opened and closed for that.
   */
  private async readOwnMode(cwd: string): Promise<string | undefined> {
    const canClose = Boolean(this.capabilities?.sessionCapabilities?.close);
    // Where sessions cannot be closed, asking again would pile them up
    const isFresh = this.ownMode && Date.now() - this.ownMode.at < OWN_MODE_TTL_MS;
    if (this.ownMode && (isFresh || (this.ownMode.id && !canClose))) return this.ownMode.id;
    const created = (await this.request(
      "session/new",
      { cwd, mcpServers: [] },
      OWN_MODE_TIMEOUT_MS,
    ).catch(() => null)) as unknown as AcpSessionNewResult | null;
    if (created?.sessionId && canClose) {
      void this.request("session/close", { sessionId: created.sessionId }).catch(() => undefined);
    }
    if (!created) {
      // It could not be asked: what it said before still holds
      this.ownMode = { id: this.ownMode?.id, at: Date.now() };
      return this.ownMode.id;
    }
    this.noteOwnSettings(created);
    return created.modes?.currentModeId;
  }

  /** A new session starts with what the user configured. */
  private noteOwnSettings(created: AcpSessionNewResult): void {
    this.ownMode = { id: created.modes?.currentModeId, at: Date.now() };
    const level = findThoughtLevelOption(created.configOptions)?.currentValue;
    if (level) this.ownThoughtLevel = level;
  }

  private async setConfigOption(
    session: AcpSessionNewResult,
    configId: string,
    value: string,
  ): Promise<void> {
    const { sessionId } = session;
    const res = (await this.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    })) as { configOptions?: AcpConfigOption[] };
    const options = Array.isArray(res.configOptions)
      ? res.configOptions
      : session.configOptions?.map((o) => (o.id === configId ? { ...o, currentValue: value } : o));
    if (options) session.configOptions = options;
  }

  /** Tells which model answers instead when the agent does not take the one that was picked. */
  private async applyModel(session: AcpSessionNewResult, wanted: string): Promise<string | null> {
    const { sessionId } = session;
    const current = findModelOption(session.configOptions);
    const option = current ?? findModelOption(this.lastKnownConfigOptions);
    const wantedKey = wanted.toLowerCase();
    const isWanted = (o: { value: string; name?: string }) =>
      o.value.toLowerCase() === wantedKey || o.name?.toLowerCase() === wantedKey;
    try {
      if (option) {
        const value = configValues(option).find(isWanted)?.value ?? wanted;
        if (current?.currentValue !== value) await this.setConfigOption(session, option.id, value);
      } else {
        await this.request("session/set_model", { sessionId, modelId: wanted });
      }
      return null;
    } catch {
      if (wantedKey === "default") return null;
      return current?.currentValue ?? session.models?.currentModelId ?? "";
    }
  }

  /** Rejects when the program does not take the mode: it would then run with other permissions than shown. */
  private async applyMode(
    cwd: string,
    session: AcpSessionNewResult,
    picked: string | undefined,
    isWanted?: () => boolean,
  ): Promise<void> {
    const { sessionId } = session;
    const offered = session.modes?.availableModes ?? this.lastKnownModes ?? [];
    const offers = (id: string | undefined) => offered.some((m) => m.id === id);
    let modeId = picked;
    if (!modeId) {
      const own = await this.readOwnMode(cwd);
      modeId = [own, "default"].find(offers);
    }
    if (isWanted && !isWanted()) return;
    if (!modeId) {
      if (offered.length === 0) return;
      throw new CliModeError("Could not read the program's own permission mode. Try again, or pick a mode.");
    }
    if (!offers(modeId)) throw new CliModeError(`The program has no mode "${modeId}"`);
    const before = this.sessionModes.get(sessionId) ?? session.modes?.currentModeId;
    // Set first: the agent's correction can arrive before its answer
    this.sessionModes.set(sessionId, modeId);
    try {
      await this.request("session/set_mode", { sessionId, modeId });
    } catch (err) {
      if (before) this.sessionModes.set(sessionId, before);
      else this.sessionModes.delete(sessionId);
      // Its own mode may be one it no longer takes; its default one asks more
      if (!picked && modeId !== "default" && offers("default")) {
        return this.applyMode(cwd, session, "default", isWanted);
      }
      if (before !== modeId) throw new CliModeError(err instanceof Error ? err.message : String(err));
    }
    const used = this.sessionModes.get(sessionId);
    // During a turn the report of an earlier change may still arrive
    if (picked && !isWanted && used !== picked) {
      throw new CliModeError(`The program runs in "${used}" instead of "${picked}". Pick another mode.`);
    }
  }

  runPromptTurn(input: AcpPromptTurnInput): Promise<StreamChatResult> {
    const exec = this.turnChain
      .catch(() => undefined)
      .then(() => this.runPromptTurnSerial(input))
      .then(
        async (res) => {
          // Wait briefly for any in-flight mode RPC without freezing the UI for 30s if the server ignores mid-turn RPCs
          await Promise.race([
            this.modeChange.catch(() => undefined),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
          this.isClaimed = false;
          return res;
        },
        async (err) => {
          await Promise.race([
            this.modeChange.catch(() => undefined),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
          this.isClaimed = false;
          throw err;
        },
      );
    this.turnChain = exec.catch(() => undefined);
    return exec;
  }

  private async runPromptTurnSerial(input: AcpPromptTurnInput): Promise<StreamChatResult> {
    const startedAt = Date.now();
    let session: AcpSessionNewResult;
    let appliedMode: string | undefined;
    let promptBlocks: AcpContentBlock[];
    try {
      await raceWithSignal(this.initialize(), input.signal);
      const cwd = input.launch.cwd || safeHomedir() || "/";
      const ensured = await raceWithSignal(
        this.ensureSession(cwd, input.resumeSessionId),
        input.signal,
      );
      session = ensured.session;
      const resumed = ensured.resumed;

      if (input.signal?.aborted) {
        throw new Error("Request aborted");
      }

      if (input.modelId && input.modelId.trim()) {
        const wanted = input.modelId.trim();
        const used = await raceWithSignal(this.applyModel(session, wanted), input.signal);
        input.callbacks.onModel?.(wanted, used);
      }

      appliedMode = input.mode();
      await raceWithSignal(this.applyMode(cwd, session, appliedMode), input.signal);

      const configOptions = session.configOptions ?? this.lastKnownConfigOptions;
      if (input.reasoningEffort === "none" && !this.ownThoughtLevel && findThoughtLevelOption(configOptions)) {
        await raceWithSignal(this.readOwnMode(cwd), input.signal);
      }
      const thoughtOpt = matchAcpThoughtLevelOption(
        input.reasoningEffort,
        configOptions,
        this.ownThoughtLevel,
      );
      const currentLevel = findThoughtLevelOption(session.configOptions)?.currentValue;
      if (thoughtOpt && thoughtOpt.value !== currentLevel) {
        await raceWithSignal(
          this.setConfigOption(session, thoughtOpt.configId, thoughtOpt.value).catch(() => undefined),
          input.signal,
        );
      }

      promptBlocks = await input.buildPromptBlocks(resumed, this.capabilities);
      if (input.signal?.aborted) {
        throw new Error("Request aborted");
      }
    } catch (err) {
      if (input.signal?.aborted) {
        // Tear down so aborted pre-prompt RPCs cannot leave a poisoned client in the pool
        this.close();
      }
      throw err;
    }

    const cwd = input.launch.cwd || safeHomedir() || "/";

    input.callbacks.onSessionId?.(session.sessionId);
    input.callbacks.onModes?.(session.modes?.availableModes ?? this.lastKnownModes ?? [], this.ownMode?.id);
    this.activeSessionId = session.sessionId;
    this.activeCallbacks = input.callbacks;
    this.activeTurnUsage = {};

    let cancelGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
    let forceReject: ((err: Error) => void) | null = null;

    const onAbort = () => {
      this.notify("session/cancel", { sessionId: session.sessionId });
      if (!cancelGraceTimer) {
        cancelGraceTimer = setTimeout(() => {
          this.close();
          forceReject?.(new Error("Request aborted"));
        }, CANCEL_GRACE_MS);
      }
    };
    if (input.signal) {
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      const promptPromise = this.request<Record<string, unknown>>(
        "session/prompt",
        { sessionId: session.sessionId, prompt: promptBlocks },
        // The watchdog below notices a stuck agent, and waiting for the user is not being stuck
        null,
      );
      const result = await new Promise<AcpPromptResult>((resolve, reject) => {
        let settled = false;
        let refusedMode: CliModeError | null = null;
        const finishOk = (res: AcpPromptResult) => {
          if (settled) return;
          if (refusedMode) return finishErr(refusedMode);
          settled = true;
          if (idleWatchdog) clearTimeout(idleWatchdog);
          if (cancelGraceTimer) clearTimeout(cancelGraceTimer);
          resolve(res);
        };
        const finishErr = (err: Error) => {
          if (settled) return;
          settled = true;
          if (idleWatchdog) clearTimeout(idleWatchdog);
          if (cancelGraceTimer) clearTimeout(cancelGraceTimer);
          reject(refusedMode ?? err);
        };
        forceReject = finishErr;
        const resetWatchdog = () => {
          if (settled) return;
          if (idleWatchdog) clearTimeout(idleWatchdog);
          idleWatchdog = setTimeout(() => {
            // Waiting for the user's answer is not a stuck agent
            if (this.pendingAsks > 0) return resetWatchdog();
            this.notify("session/cancel", { sessionId: session.sessionId });
            // Tear down wedged server so it never poisons future pooled turns
            this.close();
            finishErr(new Error("ACP turn timed out (5m idle)"));
          }, PROMPT_IDLE_TIMEOUT_MS);
        };
        // An agent that never asks would not notice a mode picked during the turn
        const followMode = () => {
          const picked = input.mode();
          if (settled || picked === appliedMode) return;
          appliedMode = picked;
          const isWanted = () => !settled && input.mode() === picked;
          this.modeChange = this.modeChange
            .then(() => this.applyMode(cwd, session, picked, isWanted))
            .catch((err: unknown) => {
              if (settled) return;
              // Some ACP servers queue mid-turn RPCs until prompt finishes — never kill a healthy turn on timeout
              if (err instanceof Error && /timed out/i.test(err.message)) return;
              refusedMode = err instanceof CliModeError ? err : new CliModeError(String(err));
              this.notify("session/cancel", { sessionId: session.sessionId });
              if (!cancelGraceTimer) {
                cancelGraceTimer = setTimeout(() => {
                  this.close();
                  finishErr(refusedMode ?? new Error("Mode change refused"));
                }, CANCEL_GRACE_MS);
              }
            });
        };
        this.activeTurnTouch = () => {
          resetWatchdog();
          followMode();
        };
        resetWatchdog();
        promptPromise.then(
          (res) => finishOk(res as unknown as AcpPromptResult),
          (err) => finishErr(err instanceof Error ? err : new Error(String(err))),
        );
      });

      if (input.signal?.aborted) {
        throw new Error("Request aborted");
      }

      const wallMs = Math.max(1, Date.now() - startedAt);
      const promptTokens = result.usage?.inputTokens ?? this.activeTurnUsage.promptTokens;
      const outputTokens = result.usage?.outputTokens ?? this.activeTurnUsage.outputTokens;
      const metrics: TurnMetrics = {
        wallMs,
        promptN: promptTokens,
        predictedN: outputTokens,
        predTps:
          outputTokens && wallMs > 0 ? Number(((outputTokens / wallMs) * 1000).toFixed(1)) : undefined,
      };
      const stopReason = result.stopReason;
      return {
        metrics,
        toolCalls: [],
        finishReason:
          stopReason === "refusal"
            ? "refusal"
            : stopReason === "max_tokens" || stopReason === "max_turn_requests"
              ? "length"
              : "stop",
        incomplete: stopReason === "cancelled" ? true : undefined,
      };
    } finally {
      if (idleWatchdog) clearTimeout(idleWatchdog);
      if (cancelGraceTimer) clearTimeout(cancelGraceTimer);
      this.activeTurnTouch = null;
      this.activeCallbacks = null;
      this.activeSessionId = null;
      input.signal?.removeEventListener("abort", onAbort);
      this.armIdleClose();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("ACP client closed"));
    }
    this.pending.clear();
    try {
      this.child.end();
      this.child.kill();
    } catch {
      // ignore
    }
    this.onDispose?.();
  }
}

const activeClients = new Map<string, AcpClient>();
const creatingClients = new Map<string, Promise<AcpClient>>();
let running = new AbortController();

/** Aborts when everything that runs now has to end. */
export const shutdownSignal = (): AbortSignal => running.signal;

function poolKeyOf(spec: AcpServerLaunchSpec): string {
  return `${spec.key}::${spec.binaryPath}::${spec.cwd ?? ""}`;
}

const MAX_POOL_PER_KEY = 8;

/**
 * The client for one turn. A client answers one question at a time, so conversations that are answered
 * together each get their own, if possible the one that already knows the conversation.
 */
export async function claimAcpClient(
  spec: AcpServerLaunchSpec,
  sessionId = "",
  start?: typeof startProgram,
): Promise<AcpClient> {
  const base = poolKeyOf(spec);
  for (const [key, client] of activeClients) {
    const isSameFolder = key === base || key.startsWith(`${base}::`);
    if (isSameFolder && client.isAlive && client.knownSessions.has(sessionId) && client.claim()) return client;
  }
  for (let n = 1; n <= MAX_POOL_PER_KEY; n++) {
    const client = await getOrCreateAcpClient(spec, n, start);
    if (!client.isAlive) {
      throw new Error("ACP process exited before accepting a turn");
    }
    if (client.claim()) return client;
  }
  throw new Error("Too many concurrent ACP turns for this workspace");
}

export async function getOrCreateAcpClient(
  spec: AcpServerLaunchSpec,
  n = 1,
  start?: typeof startProgram,
): Promise<AcpClient> {
  const key = n > 1 ? `${poolKeyOf(spec)}::${n}` : poolKeyOf(spec);
  const existing = activeClients.get(key);
  if (existing && existing.isAlive) {
    return existing;
  }
  const pending = creatingClients.get(key);
  if (pending) return pending;

  const shutdown = shutdownSignal();
  const createPromise = userProgramEnv()
    .then((programEnv) => {
      if (shutdown.aborted) throw new ShutdownError();
      const again = activeClients.get(key);
      if (again && again.isAlive) return again;
      const normalizedSpec: AcpServerLaunchSpec = {
        ...spec,
        cwd: spec.cwd || safeHomedir() || undefined,
      };
      const client = new AcpClient(normalizedSpec, programEnv, () => {
        if (activeClients.get(key) === client) activeClients.delete(key);
      }, start?.(normalizedSpec, programEnv));
      activeClients.set(key, client);
      return client;
    })
    .finally(() => {
      if (creatingClients.get(key) === createPromise) creatingClients.delete(key);
    });

  creatingClients.set(key, createPromise);
  return createPromise;
}

/** Closes the clients that know a conversation, which went on elsewhere: what they know of it is old. */
export function forgetAcpSession(sessionId: string): void {
  for (const client of [...activeClients.values()]) {
    if (client.knownSessions.has(sessionId) && !client.isBusy) client.close();
  }
}

/** Runs a client of its own for one task. */
export async function withAcpClient<T>(spec: AcpServerLaunchSpec, use: (client: AcpClient) => Promise<T>): Promise<T> {
  const stopSignal = shutdownSignal();
  if (stopSignal.aborted) throw new ShutdownError();
  const env = await userProgramEnv();
  if (stopSignal.aborted) throw new ShutdownError();
  const client = new AcpClient(spec, env);
  const onStop = () => client.close();
  stopSignal.addEventListener("abort", onStop, { once: true });
  try {
    return await use(client);
  } finally {
    stopSignal.removeEventListener("abort", onStop);
    client.close();
  }
}

/** Ends every CLI at work, also those without an adapter. With `forGood` none starts any more, as when the app quits. */
export function shutdownAllAcpClients(forGood = false): void {
  const ending = running;
  if (!forGood && !ending.signal.aborted) running = new AbortController();
  ending.abort();
  for (const client of Array.from(activeClients.values())) {
    client.close();
  }
  activeClients.clear();
  creatingClients.clear();
}

function withClearedTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(label)), timeoutMs);
    promise.then(
      (v) => {
        if (timer) clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Probes any ACP v1 server (`initialize` + `session/new`) to discover live server
 * version and `availableModels` without duplicating vendor-specific CLI parsers.
 */
export async function probeAcpServer(
  spec: AcpServerLaunchSpec,
  timeoutMs = 10_000,
): Promise<{
  ok: boolean;
  version: string;
  models: AcpModelInfo[];
  capabilities?: AcpAgentCapabilities;
}> {
  const stopSignal = shutdownSignal();
  if (stopSignal.aborted) return { ok: false, version: "", models: [] };
  let client: AcpClient | null = null;
  const onStop = () => client?.close();
  stopSignal.addEventListener("abort", onStop, { once: true });
  try {
    const env = await userProgramEnv();
    if (stopSignal.aborted) return { ok: false, version: "", models: [] };
    client = new AcpClient(spec, env);
    const init = await withClearedTimeout(client.initialize(), timeoutMs, "ACP probe timed out");
    const { session } = await withClearedTimeout(
      client.ensureSession(spec.cwd || safeHomedir() || "/"),
      timeoutMs,
      "ACP session/new timed out",
    );
    return {
      ok: true,
      version: init.agentInfo?.version ?? "",
      models: session.models?.availableModels ?? [],
      capabilities: init.agentCapabilities,
    };
  } catch {
    return { ok: false, version: "", models: [] };
  } finally {
    stopSignal.removeEventListener("abort", onStop);
    client?.close();
  }
}
