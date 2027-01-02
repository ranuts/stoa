import { decodeToolMediaResult, encodeToolMediaResult, isMediaCapableTool } from "@stoa/inference";
import { formatApprovalDetail } from "./approvals";
import {
  checkReadPathSecurity,
  executeLocalTool,
  isMutatingTool,
  isReadFsTool,
  isSensitiveReadTool,
  MAX_TOOL_OUTPUT_CHARS,
  spillAndCompactToolOutput,
  withToolTimeout,
  type ApprovalOutcome,
  type ApprovalRequest,
} from "./";
import { tokensPerChar } from "./rag";
import { compactToolOutput } from "./tools/sandbox";
import { isExternalTool, toolDisplayName } from "./tools/schema";
import { chromeNeedsApproval, fetchNeedsApproval, type KnownWeb } from "./web-access";
import { isOsSandboxAvailable } from "./tools/os-sandbox";
import {
  approvalScopeKey,
  assessToolRisk,
  buildWriteFileDiffPreview,
  captureWriteBackup,
  shellAccess,
  saveWriteBackup,
} from "./hitl";
import { callChromeMcpTool, type StdioMcpConnection } from "../mcp-stdio";
import { MAY_HAVE_RUN, TOOL_CALL_TIMEOUT_MS } from "../mcp";
import { keepUndone } from "../task-state";
import type { CloudSearchConfig } from "../web";
import type { ArtifactItem, PlanStep, Session, ToolCallRecord } from "../types";

/** One result may take this share of the context, so that several still fit in a turn. */
const OUTPUT_CONTEXT_SHARE = 0.04;
/** Lines the model asked for by number are worth more room than a whole file or log. */
const RANGE_CONTEXT_SHARE = 0.16;
/** What the thread keeps of a result for display. */
const RECORDED_OUTPUT_CHARS = 8000;

/** How many characters of a tool's output the model gets. */
export function toolOutputLimit(
  contextTokens: number,
  tc: { name: string; args: string },
  output: string,
): number {
  const isRange = tc.name === "read_text_file" && /"(?:startLine|endLine)"\s*:\s*\d/.test(tc.args);
  const share = isRange ? RANGE_CONTEXT_SHARE : OUTPUT_CONTEXT_SHARE;
  return Math.max(MAX_TOOL_OUTPUT_CHARS, Math.floor((contextTokens * share) / tokensPerChar(output)));
}

function urlArg(rawArgs: string): string {
  try {
    return String((JSON.parse(rawArgs) as { url?: unknown }).url ?? "");
  } catch {
    return "";
  }
}

async function listChromePages(ctx: SingleToolExecutionContext): Promise<string> {
  const listed = await ctx.callExtraMcpTool?.("chrome__list_pages", "{}");
  return listed ?? (ctx.chromeMcpConn ? await callChromeMcpTool("chrome__list_pages", "{}") : "");
}

/** A result that says the tool did not do its work. */
const FAILED_OUTPUT_RE = /^Error|\[exit (?!0\])-?\d+\](?:\n\[Sandbox [^\n]*)?$/;

export interface SingleToolExecutionContext {
  sessionId: string;
  assistantMsgId: string;
  permissionMode: "ask" | "readonly" | "auto";
  workspaceDir: string;
  chromeMcpConn: StdioMcpConnection | null;
  callExtraMcpTool?: (toolName: string, rawArgs: string, signal?: AbortSignal) => Promise<string | null>;
  cloudSearch?: CloudSearchConfig;
  /** Without it every site counts as new. */
  knownWeb?: () => KnownWeb;
  /** Context size of the model that reads the results. */
  contextTokens: number;
  executedTools: ToolCallRecord[];
  publishedArtifacts: ArtifactItem[];
  nextId: (prefix: string) => string;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  abortSignal?: AbortSignal;
  requestToolApproval: (req: ApprovalRequest) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[]) => Promise<string>;
  onPublishArtifact?: (artifact: ArtifactItem) => void;
  onUpdatePlan: (steps: PlanStep[]) => void;
  /** A tool that can change something ran to its end. */
  onChanged?: () => void;
  onRecordDeliverable: (toolName: string, rawArgs: string, toolCallId: string) => void;
}

/**
 * Dispatches one model-emitted tool call through repeat-call guard, built-in
 * UI tools (`update_plan`, `publish_artifact`, `ask_user`), read/write HITL
 * security policy, backup capture, live shell output streaming, and MCP/Chrome/local
 * execution. Returns the compacted tool output string for the next model turn.
 */
export async function executeSingleToolCall(
  ctx: SingleToolExecutionContext,
  tc: { id: string; name: string; args: string },
  check: { repeated: boolean; advisory?: string },
  runLocalTool = executeLocalTool,
): Promise<string> {
  const { sessionId, assistantMsgId, executedTools, publishedArtifacts, nextId } = ctx;
  // Providers reuse ids such as `call_0` across turns, and undo looks a write up by this one
  const tcId = nextId("tc");
  let output: string;
  let isRefused = false;

  if (check.repeated && check.advisory) {
    output = check.advisory;
  } else if (tc.name === "update_plan") {
    try {
      const parsed = JSON.parse(tc.args) as { steps?: Array<{ title?: string; status?: string }> };
      const validSteps: PlanStep[] = (parsed.steps ?? [])
        .filter((s) => typeof s?.title === "string" && s.title.trim())
        .slice(0, 12)
        .map((s) => ({
          title: String(s.title).trim(),
          status: s.status === "done" || s.status === "in_progress" ? s.status : "pending",
        }));
      ctx.onUpdatePlan(validSteps);
      ctx.updateSession(sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsgId ? { ...m, plan: validSteps } : m,
        ),
      }));
      const doneCount = validSteps.filter((s) => s.status === "done").length;
      output = JSON.stringify({ ok: true, total: validSteps.length, done: doneCount });
    } catch {
      output = "Error: invalid steps JSON for update_plan";
    }
  } else if (tc.name === "publish_artifact") {
    try {
      const parsed = JSON.parse(tc.args || "{}") as {
        id?: string;
        title?: string;
        kind?: string;
        lang?: string;
        content?: string;
      };
      const title = String(parsed.title ?? "Artifact").trim() || "Artifact";
      const kind = String(parsed.kind ?? "html").trim().toLowerCase();
      const lang = kind === "code" ? String(parsed.lang ?? "txt").trim() || "txt" : kind;
      const content = String(parsed.content ?? "");
      if (!content.trim()) {
        output = "Error: artifact content must be non-empty";
      } else {
        const id =
          String(parsed.id ?? title)
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .slice(0, 40) || "artifact";
        const existingIdx = publishedArtifacts.findIndex((a) => a.id === id);
        const prev = existingIdx >= 0 ? publishedArtifacts[existingIdx] : undefined;
        const nextVer = (prev?.version ?? 0) + 1;
        const versions = [
          ...(prev?.versions ?? []),
          { version: nextVer, content, createdAt: Date.now() },
        ];
        const item: ArtifactItem = {
          id,
          title,
          lang,
          content,
          version: nextVer,
          versions,
        };
        if (existingIdx >= 0) publishedArtifacts[existingIdx] = item;
        else publishedArtifacts.push(item);
        ctx.onPublishArtifact?.(item);
        ctx.updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsgId ? { ...m, artifacts: [...publishedArtifacts] } : m,
          ),
        }));
        output = JSON.stringify({ ok: true, id, title, lang, version: nextVer });
      }
    } catch {
      output = "Error: invalid JSON for publish_artifact";
    }
  } else if (tc.name === "ask_user") {
    let question = "Please clarify how you would like me to proceed.";
    let options: string[] = [];
    try {
      const parsed = JSON.parse(tc.args) as { question?: string; options?: unknown };
      if (typeof parsed.question === "string" && parsed.question.trim()) {
        question = parsed.question.trim();
      }
      if (Array.isArray(parsed.options)) {
        options = parsed.options.map((o) => String(o)).filter(Boolean).slice(0, 5);
      }
    } catch {
      // fallback
    }
    const userAnswer = await ctx.requestAskUser(question, options);
    output = JSON.stringify({ question, user_answer: userAnswer });
  } else {
    let approved = true;
    let denialFeedback: string | undefined;
    let blockedSensitive = false;
    let approvedSensitiveRead = false;

    if (isReadFsTool(tc.name)) {
      let rawTargetPath = "";
      try {
        const parsed = JSON.parse(tc.args || "{}") as { path?: string };
        rawTargetPath = String(parsed.path ?? ctx.workspaceDir ?? "");
      } catch {
        rawTargetPath = "";
      }
      const readGuard = checkReadPathSecurity(rawTargetPath, ctx.workspaceDir || undefined);
      if (readGuard.requiresApproval) {
        if (ctx.permissionMode === "readonly" && readGuard.isSensitive) {
          approved = false;
          blockedSensitive = true;
        } else {
          const outcome = await ctx.requestToolApproval({
            toolName: tc.name,
            summary:
              tc.name === "read_text_file"
                ? "Read local file"
                : tc.name === "search_workspace"
                  ? "Search local directory"
                  : tc.name === "glob_files"
                    ? "Find files in directory"
                    : "List local directory",
            detail: readGuard.resolvedPath || rawTargetPath,
            riskLevel: readGuard.isSensitive ? "high" : "normal",
            riskCode: readGuard.isSensitive
              ? "read_secret"
              : !ctx.workspaceDir
                ? "read_no_workspace"
                : "read_outside_workspace",
            riskReason: readGuard.reason,
            scopeKey: readGuard.isSensitive ? null : `read:${readGuard.resolvedPath}`,
            scopeLabel: readGuard.isSensitive ? undefined : readGuard.resolvedPath,
          });
          approved = outcome.decision !== "deny";
          approvedSensitiveRead = approved && readGuard.isSensitive;
          denialFeedback = outcome.feedback;
        }
      }
    } else if (tc.name === "fetch_url") {
      const web = fetchNeedsApproval(urlArg(tc.args), ctx.knownWeb?.() ?? { userText: "", foundText: "" });
      if (web) {
        const outcome = await ctx.requestToolApproval({ toolName: tc.name, summary: "Open web page", ...web });
        approved = outcome.decision !== "deny";
        denialFeedback = outcome.feedback;
      }
    } else if (isSensitiveReadTool(tc.name)) {
      if (ctx.permissionMode === "readonly") {
        approved = false;
      } else if (ctx.permissionMode === "ask") {
        const outcome = await ctx.requestToolApproval({
          toolName: tc.name,
          summary:
            tc.name === "read_clipboard"
              ? "Read system clipboard"
              : "Read active Chrome browser tab",
          detail:
            tc.name === "read_clipboard"
              ? "May contain passwords, OTP codes, or private snippets."
              : "Reads the title, URL, and text of your active Chrome tab.",
          riskLevel: "normal",
          scopeKey: tc.name,
          scopeLabel: tc.name,
        });
        approved = outcome.decision !== "deny";
        denialFeedback = outcome.feedback;
      }
    } else if (isMutatingTool(tc.name)) {
      if (ctx.permissionMode === "readonly") {
        approved = false;
      } else {
        const workspace = ctx.workspaceDir || undefined;
        const unconfinedShell = tc.name === "run_shell" && !(await isOsSandboxAvailable());
        const assessed = assessToolRisk(tc.name, tc.args, workspace);
        // Never hide a specific destructive/exfil risk behind a generic no_os_sandbox banner
        const risk =
          unconfinedShell && assessed.level !== "high"
            ? {
                level: "high" as const,
                code: "no_os_sandbox" as const,
                reason: "No OS sandbox on this machine confines the command",
              }
            : assessed;
        const scope =
          risk.level === "high"
            ? { key: null, label: "" }
            : approvalScopeKey(tc.name, tc.args, workspace);
        // Auto mode skips routine confirmations only; destructive calls still need one.
        const site =
          ctx.permissionMode === "auto" && risk.level !== "high" && tc.name.startsWith("chrome__")
            ? await chromeNeedsApproval(tc.name, tc.args, () => listChromePages(ctx))
            : null;
        const needsApproval = ctx.permissionMode === "ask" || risk.level === "high" || site !== null;
        if (needsApproval) {
          const diffDetail =
            tc.name === "write_text_file" || tc.name === "edit_file"
              ? await buildWriteFileDiffPreview(tc.name, tc.args, ctx.workspaceDir || undefined)
              : null;
          const outcome = await ctx.requestToolApproval({
            toolName: tc.name,
            summary:
              tc.name === "run_shell"
                ? "Run shell command"
                : tc.name === "run_applescript"
                  ? "Run AppleScript"
                  : tc.name === "open_app_or_url"
                    ? "Open app or URL"
                    : tc.name === "edit_file"
                      ? "Edit local file"
                      : isExternalTool(tc.name)
                        ? `Use ${toolDisplayName(tc.name)}`
                        : "Write local file",
            detail: diffDetail ?? formatApprovalDetail(tc.name, tc.args),
            riskLevel: risk.level,
            riskCode: risk.code,
            riskReason: risk.reason,
            scopeKey: scope.key,
            scopeLabel: scope.label,
            ...site,
          });
          approved = outcome.decision !== "deny";
          denialFeedback = outcome.feedback;
        }
      }
    }

    if (!approved) {
      isRefused = true;
      output = blockedSensitive
        ? `Blocked: sensitive path access denied ("${tc.name}").`
        : ctx.permissionMode === "readonly"
          ? `Blocked: Stoa is in Read-Only permission mode ("${tc.name}" denied).`
          : denialFeedback
            ? `User denied "${tc.name}" with feedback: "${denialFeedback}". Adjust your approach based on this guidance.`
            : `User denied execution of "${tc.name}". Continue without running this tool.`;
    } else {
      const backup =
        tc.name === "write_text_file" || tc.name === "edit_file"
          ? await captureWriteBackup(tc.name, tc.args, ctx.workspaceDir || undefined)
          : null;
      if (ctx.abortSignal?.aborted) {
        return "[Aborted by user]";
      }
      const liveIndex = executedTools.length;
      const isShell = tc.name === "run_shell";
      executedTools.push({
        id: tcId,
        name: tc.name,
        args: tc.args,
        status: "running",
        ...(isShell ? { result: "Running…" } : {}),
      });
      ctx.updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsgId
              ? { ...m, toolCalls: keepUndone([...executedTools], m.toolCalls, (c) => c.id) }
              : m,
          ),
        }));
      const givenUp = new AbortController();
      const stoppable = <T>(call: (signal: AbortSignal) => Promise<T>) =>
        withToolTimeout(
          tc.name,
          TOOL_CALL_TIMEOUT_MS,
          () => call(givenUp.signal),
          () => givenUp.abort(),
          ctx.abortSignal,
        );
      let lastPartialSyncAt = 0;
      let rawOut: string;
      try {
        const { callExtraMcpTool } = ctx;
        const extraOut =
          callExtraMcpTool && isExternalTool(tc.name)
            ? await stoppable((signal) => callExtraMcpTool(tc.name, tc.args, signal))
            : null;
        const isChrome =
          extraOut === null && tc.name.startsWith("chrome__") && ctx.chromeMcpConn !== null;
        rawOut =
          extraOut !== null
            ? extraOut
            : isChrome
                ? await stoppable((signal) => callChromeMcpTool(tc.name, tc.args, signal))
                : await runLocalTool(
                    tc.name,
                    tc.args,
                    ctx.workspaceDir || undefined,
                    isShell
                      ? (partial) => {
                          executedTools[liveIndex] = {
                            id: tcId,
                            name: tc.name,
                            args: tc.args,
                            result: partial,
                            status: "running",
                          };
                          const now = Date.now();
                          if (now - lastPartialSyncAt < 120) return;
                          lastPartialSyncAt = now;
                          ctx.updateSession(sessionId, (s) => ({
                            ...s,
                            messages: s.messages.map((m) =>
                              m.id === assistantMsgId
                                ? { ...m, toolCalls: keepUndone([...executedTools], m.toolCalls, (c) => c.id) }
                                : m,
                            ),
                          }));
                        }
                      : undefined,
                    {
                      signal: ctx.abortSignal,
                      allowSensitiveRead: approvedSensitiveRead,
                      // Such a command is high risk, so it only gets here once the user approved it
                      ...(tc.name === "run_shell" ? shellAccess(tc.args, ctx.workspaceDir) : {}),
                      cloudSearch: ctx.cloudSearch,
                    },
                  );
      } catch (toolErr) {
        const reason = toolErr instanceof Error ? toolErr.message : String(toolErr);
        rawOut = `Error running ${tc.name}: ${reason}${givenUp.signal.aborted ? `. ${MAY_HAVE_RUN}` : ""}`;
      }
      const decodedMedia = isMediaCapableTool(tc.name)
        ? decodeToolMediaResult(rawOut)
        : { text: rawOut, images: [] };
      const compactedText = await spillAndCompactToolOutput(
        tc.name,
        decodedMedia.text,
        toolOutputLimit(ctx.contextTokens, tc, decodedMedia.text),
      );
      output =
        decodedMedia.images.length > 0
          ? encodeToolMediaResult(compactedText, decodedMedia.images)
          : compactedText;
      // The model is told to check what a call without an answer has done, so it may look again too
      const hasChanged = !FAILED_OUTPUT_RE.test(decodedMedia.text) || decodedMedia.text.endsWith(MAY_HAVE_RUN);
      if (isMutatingTool(tc.name) && hasChanged) ctx.onChanged?.();
      if (!decodedMedia.text.startsWith("Error")) {
        ctx.onRecordDeliverable(tc.name, tc.args, tcId);
        if (backup) await saveWriteBackup(sessionId, tcId, backup);
      }
      executedTools[liveIndex] = {
        id: tcId,
        name: tc.name,
        args: tc.args,
        result: compactToolOutput(compactedText, RECORDED_OUTPUT_CHARS),
        status: decodedMedia.text.startsWith("Error") ? "error" : "done",
      };
    }
  }

  if (!executedTools.some((item) => item.id === tcId)) {
    executedTools.push({
      id: tcId,
      name: tc.name,
      args: tc.args,
      result: compactToolOutput(output, RECORDED_OUTPUT_CHARS),
      status: isRefused || output.startsWith("Error") ? "error" : "done",
    });
  }
  ctx.updateSession(sessionId, (s) => ({
    ...s,
    messages: s.messages.map((m) =>
      m.id === assistantMsgId
        ? { ...m, toolCalls: keepUndone([...executedTools], m.toolCalls, (c) => c.id) }
        : m,
    ),
  }));
  return output;
}
