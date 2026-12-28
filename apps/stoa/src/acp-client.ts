import os from "os";
import { type ChildProcess, spawn } from "process";
import {
  isAcpRpcNotification,
  isAcpRpcRequest,
  isAcpRpcResponse,
  matchAcpModeId,
  normalizeAcpSessionUpdate,
  selectAcpPermissionOption,
  type AcpAgentCapabilities,
  type AcpContentBlock,
  type AcpInitializeResult,
  type AcpModelInfo,
  type AcpNormalizedToolEvent,
  type AcpPermissionRequestParams,
  type AcpPromptResult,
  type AcpSessionNewResult,
} from "@stoa/core/protocol";
import type { StreamChatResult } from "./inference/client";
import { detectPlatform, userProgramPath } from "./platform";
import type { TurnMetrics } from "./types";

export interface AcpServerLaunchSpec {
  /** Stable pool key (e.g. `agy`, `claude`, `codex`, `gemini`). */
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
  onPermissionRequest?: (req: {
    toolName: string;
    summary: string;
    detail: string;
    options: Array<{ id: string; label: string; kind?: string }>;
  }) => Promise<"allow-once" | "allow-session" | "deny">;
}

export interface AcpPromptTurnInput {
  launch: AcpServerLaunchSpec;
  promptBlocks: AcpContentBlock[];
  modelId?: string;
  permissionMode: "readonly" | "ask" | "auto";
  resumeSessionId?: string;
  signal?: AbortSignal;
  callbacks: AcpTurnCallbacks;
}

interface PendingRpc {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const POOL_IDLE_TTL_MS = 10 * 60_000;
const RPC_DEFAULT_TIMEOUT_MS = 30_000;
const PROMPT_IDLE_TIMEOUT_MS = 5 * 60_000;

/**
 * Persistent JSON-RPC 2.0 over stdio client for any Agent Client Protocol (ACP v1) server
 * (`agy acp`, `claude-agent-acp`, `codex-acp`, `gemini --experimental-acp`, `opencode acp`, etc.).
 */
export class AcpClient {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, PendingRpc>();
  private nextId = 1;
  private closed = false;
  private stderrBuf = "";
  private activeSessionId: string | null = null;
  private activeCallbacks: AcpTurnCallbacks | null = null;
  private activePermissionMode: "readonly" | "ask" | "auto" = "ask";
  private activeTurnTouch: (() => void) | null = null;
  private activeTurnUsage: { promptTokens?: number; outputTokens?: number } = {};
  private idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onDispose?: () => void;

  public initialized: AcpInitializeResult | null = null;
  public readonly knownSessions = new Map<string, AcpSessionNewResult>();

  constructor(
    spec: AcpServerLaunchSpec,
    mergedPath: string,
    onDispose?: () => void,
  ) {
    this.onDispose = onDispose;
    const isWin = detectPlatform() === "windows";
    const cwd = spec.cwd || os.homedir() || undefined;
    this.child = isWin
      ? spawn(spec.binaryPath, spec.args, { lines: true, stdin: "pipe", cwd })
      : spawn(
          "/usr/bin/env",
          [`PATH=${mergedPath}`, spec.binaryPath, ...spec.args],
          { lines: true, stdin: "pipe", cwd },
        );

    this.child.on("stdout", (line) => this.handleStdoutLine(line));
    this.child.on("stderr", (line) => {
      if (this.stderrBuf.length < 4000) this.stderrBuf += `${line}\n`;
    });
    this.child.on("exit", (res) => {
      this.handleProcessExit(res.code ?? -1);
    });
    this.armIdleClose();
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
      if (this.pending.size === 0 && !this.activeCallbacks) {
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
    timeoutMs = RPC_DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("ACP connection closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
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
        if (this.activeSessionId && sid && sid !== this.activeSessionId) return;
        const update = parsed.params.update;
        if (!update || typeof update !== "object") return;
        const normalized = normalizeAcpSessionUpdate(update as Record<string, unknown>);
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
      let decision: "allow-once" | "allow-session" | "deny";
      if (this.activePermissionMode === "auto") {
        decision = "allow-once";
      } else if (this.activePermissionMode === "readonly") {
        decision = "deny";
      } else if (this.activeCallbacks?.onPermissionRequest) {
        const title = String(req.toolCall?.title ?? req.toolCall?.kind ?? "Agent action");
        const detail =
          req.toolCall?.rawInput !== undefined
            ? (() => {
                try {
                  return JSON.stringify(req.toolCall.rawInput, null, 2);
                } catch {
                  return String(req.toolCall.rawInput);
                }
              })()
            : title;
        try {
          decision = await this.activeCallbacks.onPermissionRequest({
            toolName: title,
            summary: title,
            detail,
            options: options.map((o) => ({
              id: o.optionId,
              label: o.name || o.kind || o.optionId,
              kind: o.kind,
            })),
          });
        } catch {
          decision = "deny";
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

    // Unsupported client capability request: return standard JSON-RPC Method Not Found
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

  async initialize(): Promise<AcpInitializeResult> {
    if (this.initialized) return this.initialized;
    const res = await this.request<Record<string, unknown>>("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "stoa", version: "0.1.5" },
    });
    this.initialized = res as unknown as AcpInitializeResult;
    return this.initialized;
  }

  async ensureSession(cwd: string, resumeSessionId?: string): Promise<AcpSessionNewResult> {
    if (resumeSessionId && this.knownSessions.has(resumeSessionId)) {
      return this.knownSessions.get(resumeSessionId)!;
    }
    if (resumeSessionId && this.capabilities?.loadSession) {
      try {
        await this.request("session/load", {
          sessionId: resumeSessionId,
          cwd,
          mcpServers: [],
        });
        const loaded: AcpSessionNewResult = { sessionId: resumeSessionId };
        this.knownSessions.set(resumeSessionId, loaded);
        return loaded;
      } catch {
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
    this.knownSessions.set(created.sessionId, created);
    return created;
  }

  async runPromptTurn(input: AcpPromptTurnInput): Promise<StreamChatResult> {
    const startedAt = Date.now();
    await this.initialize();
    const cwd = input.launch.cwd || os.homedir() || "/";
    const session = await this.ensureSession(cwd, input.resumeSessionId);
    input.callbacks.onSessionId?.(session.sessionId);

    if (input.modelId && input.modelId.trim()) {
      await this.request("session/set_model", {
        sessionId: session.sessionId,
        modelId: input.modelId.trim(),
      }).catch(() => undefined);
    }

    const mappedMode = matchAcpModeId(input.permissionMode, session.modes?.availableModes);
    if (mappedMode) {
      await this.request("session/set_mode", {
        sessionId: session.sessionId,
        modeId: mappedMode,
      }).catch(() => undefined);
    }

    this.activeSessionId = session.sessionId;
    this.activeCallbacks = input.callbacks;
    this.activePermissionMode = input.permissionMode;
    this.activeTurnUsage = {};

    const onAbort = () => {
      this.notify("session/cancel", { sessionId: session.sessionId });
    };
    if (input.signal) {
      if (input.signal.aborted) {
        this.activeCallbacks = null;
        this.activeSessionId = null;
        throw new Error("Request aborted");
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      // Extend RPC watchdog whenever streaming updates or permission prompts arrive
      let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
      const promptPromise = this.request<Record<string, unknown>>(
        "session/prompt",
        { sessionId: session.sessionId, prompt: input.promptBlocks },
        PROMPT_IDLE_TIMEOUT_MS * 6,
      );
      const result = (await new Promise<AcpPromptResult>((resolve, reject) => {
        const resetWatchdog = () => {
          if (idleWatchdog) clearTimeout(idleWatchdog);
          idleWatchdog = setTimeout(() => {
            this.notify("session/cancel", { sessionId: session.sessionId });
            reject(new Error("ACP turn timed out (5m idle)"));
          }, PROMPT_IDLE_TIMEOUT_MS);
        };
        this.activeTurnTouch = resetWatchdog;
        resetWatchdog();
        promptPromise.then(
          (res) => {
            if (idleWatchdog) clearTimeout(idleWatchdog);
            resolve(res as unknown as AcpPromptResult);
          },
          (err) => {
            if (idleWatchdog) clearTimeout(idleWatchdog);
            reject(err);
          },
        );
      })) as AcpPromptResult;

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
        finishReason: stopReason === "max_tokens" ? "length" : "stop",
        incomplete: stopReason === "cancelled" ? true : undefined,
      };
    } finally {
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

function poolKeyOf(spec: AcpServerLaunchSpec): string {
  return `${spec.key}::${spec.binaryPath}::${spec.cwd ?? ""}`;
}

export async function getOrCreateAcpClient(spec: AcpServerLaunchSpec): Promise<AcpClient> {
  const key = poolKeyOf(spec);
  const existing = activeClients.get(key);
  if (existing && existing.isAlive) {
    return existing;
  }
  const mergedPath = await userProgramPath();
  const client = new AcpClient(spec, mergedPath, () => {
    if (activeClients.get(key) === client) activeClients.delete(key);
  });
  activeClients.set(key, client);
  return client;
}

export function shutdownAllAcpClients(): void {
  for (const client of Array.from(activeClients.values())) {
    client.close();
  }
  activeClients.clear();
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
  const mergedPath = await userProgramPath();
  const client = new AcpClient(spec, mergedPath);
  try {
    const init = await Promise.race([
      client.initialize(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("ACP probe timed out")), timeoutMs)),
    ]);
    const session = await Promise.race([
      client.ensureSession(spec.cwd || os.homedir() || "/"),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("ACP session/new timed out")), timeoutMs)),
    ]);
    return {
      ok: true,
      version: init.agentInfo?.version ?? "",
      models: session.models?.availableModels ?? [],
      capabilities: init.agentCapabilities,
    };
  } catch {
    return { ok: false, version: "", models: [] };
  } finally {
    client.close();
  }
}
