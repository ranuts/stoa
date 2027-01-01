import type { AcpNormalizedToolEvent } from "@stoa/core/protocol";
import { friendlyModelName } from "./inference/model-names";

export type CliAuthStatus = "ready" | "needs_login" | "not_installed" | "unknown";

/** A model as the CLI itself names it. */
export interface CliModelInfo {
  /** What the CLI takes as `--model`; an alias such as `opus` follows the newest version. */
  id: string;
  name: string;
  /** Superseded: still works, but does not belong in a short list. */
  isOlder: boolean;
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

export const NO_ANSWER = -1;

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
            // Codex names the files without what changed in them
            ...(item.type === "file_change" && item.changes?.length
              ? { edits: item.changes.flatMap((c) => (c.path ? [{ path: c.path, before: "", after: "" }] : [])) }
              : {}),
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
      denied_actions?: Array<{ action?: string; display_name?: string }>;
    };
    if (String(res.status ?? "").toUpperCase() === "ERROR") {
      return { error: res.error || "Antigravity CLI error" };
    }
    const denied = (Array.isArray(res.denied_actions) ? res.denied_actions : [])
      .map((d) => d.display_name || d.action || "")
      .filter(Boolean);
    return {
      finalContent: typeof res.response === "string" ? res.response : undefined,
      sessionId: res.conversation_id?.trim() || topConvId,
      permissionDenials: denied.length > 0 ? denied : undefined,
      promptTokens: typeof res.usage?.input_tokens === "number" ? res.usage.input_tokens : undefined,
      outputTokens: typeof res.usage?.output_tokens === "number" ? res.usage.output_tokens : undefined,
    };
  }

  return null;
}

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

export function parseClaudeOwnMode(raw: string): string {
  return /"current_permission_mode":"(\w+)"/.exec(raw)?.[1] ?? "";
}
