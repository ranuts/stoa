/**
 * Agent Client Protocol (ACP v1) pure wire types & event normalization helpers.
 * Runtime-agnostic (zero `nsh`, `node:*`, or `process` imports) so desktop,
 * gateway, and pure-Bun tests share one exact ACP schema.
 */

export interface AcpJsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface AcpJsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export interface AcpJsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export type AcpWireMessage = AcpJsonRpcRequest | AcpJsonRpcNotification | AcpJsonRpcResponse;

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  sessionCapabilities?: {
    resume?: Record<string, unknown>;
    load?: Record<string, unknown>;
    close?: Record<string, unknown>;
    list?: Record<string, unknown>;
    fork?: Record<string, unknown>;
    additionalDirectories?: Record<string, unknown>;
  };
  mcpCapabilities?: {
    http?: boolean;
    sse?: boolean;
  };
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: { name?: string; version?: string; title?: string };
  authMethods?: Array<{ id: string; name?: string; description?: string }>;
}

export interface AcpModelInfo {
  modelId: string;
  name?: string;
  description?: string;
}

export interface AcpModeInfo {
  id: string;
  name?: string;
  description?: string;
}

/** `own`: as the program itself is configured, with nothing added by Stoa. */
export type CliPermission = "readonly" | "ask" | "auto" | "own";

export interface AcpConfigValue {
  value: string;
  name?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: Array<AcpConfigValue | { group: string; name?: string; options: AcpConfigValue[] }>;
}

export interface AcpSessionNewResult {
  sessionId: string;
  models?: {
    currentModelId?: string;
    availableModels?: AcpModelInfo[];
  };
  modes?: {
    currentModeId?: string;
    availableModes?: AcpModeInfo[];
  };
  configOptions?: AcpConfigOption[];
}

export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource_link"; uri: string; name?: string; mimeType?: string };

export interface AcpPlanEntry {
  content: string;
  status?: "pending" | "in_progress" | "completed" | (string & {});
  priority?: "high" | "medium" | "low" | (string & {});
}

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: "allow_once" | "allow_always" | "reject_once" | "reject_always" | (string & {});
}

export interface AcpPermissionRequestParams {
  sessionId: string;
  toolCall?: {
    toolCallId?: string;
    title?: string;
    kind?: string;
    rawInput?: unknown;
    locations?: Array<{ path?: string; line?: number }>;
  };
  options: AcpPermissionOption[];
}

export interface AcpPromptResult {
  stopReason?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
  };
}

export interface AcpNormalizedToolEvent {
  phase: "start" | "update" | "complete" | "failed";
  id: string;
  name: string;
  args: string;
  result?: string;
  filePath?: string;
  isEdit?: boolean;
}

export type AcpNormalizedEvent =
  | { kind: "content"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; tool: AcpNormalizedToolEvent }
  | { kind: "plan"; entries: Array<{ title: string; status: "pending" | "in_progress" | "done" }> }
  | { kind: "usage"; promptTokens?: number; outputTokens?: number };

export function isAcpRpcResponse(msg: unknown): msg is AcpJsonRpcResponse {
  if (!msg || typeof msg !== "object") return false;
  const r = msg as Record<string, unknown>;
  return ("id" in r) && !("method" in r);
}

export function isAcpRpcRequest(msg: unknown): msg is AcpJsonRpcRequest {
  if (!msg || typeof msg !== "object") return false;
  const r = msg as Record<string, unknown>;
  return "id" in r && typeof r.method === "string";
}

export function isAcpRpcNotification(msg: unknown): msg is AcpJsonRpcNotification {
  if (!msg || typeof msg !== "object") return false;
  const r = msg as Record<string, unknown>;
  return !("id" in r) && typeof r.method === "string";
}

/**
 * Selects the best matching ACP permission `optionId` for a Stoa HITL decision.
 * Returns `null` when no matching option exists (caller should return `{ outcome: "cancelled" }`).
 */
export function selectAcpPermissionOption(
  options: readonly AcpPermissionOption[],
  decision: "allow-once" | "allow-session" | "deny",
): string | null {
  if (options.length === 0) return null;
  const preferredKinds: string[] =
    decision === "allow-session"
      ? ["allow_always", "allow_once"]
      : decision === "allow-once"
        ? ["allow_once", "allow_always"]
        : ["reject_once", "reject_always"];
  for (const kind of preferredKinds) {
    const hit = options.find((o) => o.kind === kind);
    if (hit) return hit.optionId;
  }
  const regex =
    decision === "deny" ? /reject|deny|cancel|no/i : /allow|approve|accept|yes/i;
  const byName = options.find((o) => o.name && regex.test(o.name));
  return byName?.optionId ?? null;
}

/**
 * Maps Stoa's 3-tier permission mode (`readonly` | `ask` | `auto`) to the closest
 * mode ID advertised by an ACP server's `session/new` response. `auto` leaves the choice to the
 * agent: `ownMode`, the mode the user configured for it, wins. The other two are limits the user
 * set in Stoa, so they hold whatever the agent is configured to do.
 */
export function matchAcpModeId(
  permissionMode: CliPermission,
  availableModes?: readonly AcpModeInfo[],
  ownMode?: string,
): string | null {
  if (!availableModes || availableModes.length === 0) return null;
  const usesOwnMode = permissionMode === "auto" || permissionMode === "own";
  if (usesOwnMode && availableModes.some((m) => m.id === ownMode)) return ownMode ?? null;
  const patterns: RegExp[] =
    permissionMode === "readonly"
      ? [/^plan$/i, /read[-_ ]?only/i, /plan/i]
      : permissionMode === "auto"
        ? [/^accept[-_]?edits$/i, /^auto([-_ ]?edit)?$/i, /^yolo$/i, /^bypass/i, /accept/i]
        : [/^default$/i, /^manual$/i, /^ask$/i, /review/i, /^plan$/i];
  for (const re of patterns) {
    const hit = availableModes.find((m) => re.test(m.id) || (m.name && re.test(m.name)));
    if (hit) return hit.id;
  }
  return null;
}

/** What an option can be set to, whether or not the agent sorted it into groups. */
export function configValues(option: AcpConfigOption | undefined): AcpConfigValue[] {
  return (option?.options ?? []).flatMap((o) => ("options" in o ? o.options : [o]));
}

export function findThoughtLevelOption(
  configOptions?: readonly AcpConfigOption[],
): AcpConfigOption | undefined {
  return configOptions?.find(
    (c) =>
      c.id === "thought_level" ||
      c.category === "thought_level" ||
      /thought|reasoning|effort/i.test(c.id),
  );
}

export function findModelOption(
  configOptions?: readonly AcpConfigOption[],
): AcpConfigOption | undefined {
  return configOptions?.find((c) => c.id === "model" || c.category === "model");
}

/**
 * Matches Stoa's `reasoningEffort` to an ACP session's `thought_level` / reasoning
 * `configOption` (if advertised by the ACP server). Where thinking cannot be turned off, "none"
 * gives back `ownLevel`, the level the user configured.
 */
export function matchAcpThoughtLevelOption(
  effort: string | undefined,
  configOptions?: readonly AcpConfigOption[],
  ownLevel?: string,
): { configId: string; value: string } | null {
  if (!effort || !configOptions || configOptions.length === 0) return null;
  const opt = findThoughtLevelOption(configOptions);
  if (!opt) return null;
  const values = configValues(opt);
  const candidates =
    effort === "xhigh"
      ? ["xhigh", "max", "high"]
      : effort === "none"
        ? ["none", "off", "minimal", ownLevel ?? "default"]
        : [effort];
  for (const c of candidates) {
    const hit = values.find(
      (o) => o.value.toLowerCase() === c.toLowerCase() || (o.name && o.name.toLowerCase() === c.toLowerCase()),
    );
    if (hit) return { configId: opt.id, value: hit.value };
  }
  return null;
}

function extractTextFromContentField(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((item) => extractTextFromContentField(item))
      .filter(Boolean)
      .join("\n");
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (obj.content) return extractTextFromContentField(obj.content);
    if (typeof obj.output === "string") return obj.output;
  }
  return "";
}

function stringifyCompact(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

/**
 * Converts a single ACP `session/update` payload into a normalized event for Stoa UI.
 */
export function normalizeAcpSessionUpdate(
  update: Record<string, unknown>,
): AcpNormalizedEvent | null {
  const kind = String(update.sessionUpdate ?? update.type ?? "");
  if (kind === "agent_message_chunk") {
    const text = extractTextFromContentField(update.content);
    return text ? { kind: "content", text } : null;
  }
  if (kind === "agent_thought_chunk") {
    const text = extractTextFromContentField(update.content);
    return text ? { kind: "reasoning", text } : null;
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const id = String(update.toolCallId ?? update.id ?? `acp_tc_${Date.now()}`);
    const rawName = typeof update.name === "string" && update.name.trim() ? update.name.trim() : "";
    const rawTitle = typeof update.title === "string" && update.title.trim() ? update.title.trim() : "";
    const name = rawName || rawTitle || String(update.kind ?? "tool");
    const rawStatus = String(update.status ?? "").toLowerCase();
    const phase: AcpNormalizedToolEvent["phase"] =
      rawStatus === "completed" || rawStatus === "done" || rawStatus === "success"
        ? "complete"
        : rawStatus === "failed" || rawStatus === "error" || rawStatus === "cancelled"
          ? "failed"
          : kind === "tool_call"
            ? "start"
            : "update";
    const locations = Array.isArray(update.locations)
      ? (update.locations as Array<{ path?: string }>)
      : [];
    const filePath = locations.find((l) => typeof l.path === "string" && l.path.trim())?.path;
    const rawInput = update.rawInput ?? update.args ?? update.input;
    const args =
      stringifyCompact(rawInput) ||
      (filePath
        ? JSON.stringify({ path: filePath })
        : rawTitle && rawTitle !== name
          ? JSON.stringify({ summary: rawTitle })
          : "{}");
    const rawOutText =
      extractTextFromContentField(update.content) ||
      stringifyCompact(update.rawOutput ?? update.output);
    const toolKind = String(update.kind ?? "").toLowerCase();
    const isEdit =
      toolKind === "edit" ||
      toolKind === "write" ||
      /edit|write|create|patch/i.test(`${name} ${rawTitle}`);
    return {
      kind: "tool",
      tool: {
        phase,
        id,
        name,
        args,
        result: rawOutText ? rawOutText.slice(0, 2000) : undefined,
        filePath,
        isEdit,
      },
    };
  }
  if (kind === "plan" && Array.isArray(update.entries)) {
    const entries = (update.entries as AcpPlanEntry[])
      .filter((e) => typeof e?.content === "string" && e.content.trim().length > 0)
      .map((e) => ({
        title: e.content.trim(),
        status: (e.status === "completed"
          ? "done"
          : e.status === "in_progress"
            ? "in_progress"
            : "pending") as "pending" | "in_progress" | "done",
      }));
    return entries.length > 0 ? { kind: "plan", entries } : null;
  }
  if (kind === "usage_update") {
    const meta = update._meta as
      | { antigravity?: { turnUsage?: { inputTokens?: number; outputTokens?: number } } }
      | undefined;
    const tu = meta?.antigravity?.turnUsage;
    if (tu && (typeof tu.inputTokens === "number" || typeof tu.outputTokens === "number")) {
      return {
        kind: "usage",
        promptTokens: typeof tu.inputTokens === "number" ? tu.inputTokens : undefined,
        outputTokens: typeof tu.outputTokens === "number" ? tu.outputTokens : undefined,
      };
    }
  }
  return null;
}
