import { decodeToolMediaResult, isMediaCapableTool } from "@stoa/inference";
import {
  checkReadPathSecurity,
  isReadFsTool,
  isReadOnlyParallelizableTool,
  type RepeatCallGuard,
} from "./";

export interface BatchToolCall {
  id: string;
  name: string;
  args: string;
}

export interface BatchCheckResult {
  repeated: boolean;
  advisory?: string;
}

export function canRunToolInParallel(
  tc: Pick<BatchToolCall, "name" | "args">,
  workspaceDir?: string,
): boolean {
  if (!isReadOnlyParallelizableTool(tc.name)) return false;
  if (isReadFsTool(tc.name)) {
    let rawTargetPath = "";
    try {
      const parsed = JSON.parse(tc.args || "{}") as { path?: string };
      rawTargetPath = String(parsed.path ?? workspaceDir ?? "");
    } catch {
      rawTargetPath = "";
    }
    const rg = checkReadPathSecurity(rawTargetPath, workspaceDir || undefined);
    return rg.allowed && !rg.requiresApproval;
  }
  return true;
}

/**
 * Executes a model-emitted batch of tool calls, running safe read-only calls in
 * parallel while serializing mutating / approval-gated / repeated calls.
 * Always appends one `role: "tool"` message per emitted tool_call (orphan guard).
 */
export async function executeToolCallBatch(opts: {
  toolCalls: BatchToolCall[];
  workspaceDir?: string;
  abortSignal: AbortSignal;
  guard: RepeatCallGuard;
  extraMessages: Array<Record<string, unknown>>;
  runTool: (tc: BatchToolCall, check: BatchCheckResult) => Promise<string>;
}): Promise<BatchCheckResult[]> {
  const { toolCalls, workspaceDir, abortSignal, guard, extraMessages, runTool } = opts;
  const batchResults = new Array<string>(toolCalls.length);
  const guardChecks: BatchCheckResult[] = [];

  const settleParallel = async (tasks: Array<{ index: number; promise: Promise<void> }>) => {
    if (tasks.length === 0) return;
    const settled = await Promise.allSettled(tasks.map((t) => t.promise));
    for (let k = 0; k < settled.length; k++) {
      const r = settled[k];
      if (r.status === "rejected" && batchResults[tasks[k].index] === undefined) {
        batchResults[tasks[k].index] = `Error: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`;
      }
    }
  };

  const runIndexed = async (idx: number, tc: BatchToolCall, check: BatchCheckResult): Promise<void> => {
    batchResults[idx] = await runTool(tc, check);
  };

  const trackedParallel: Array<{ index: number; promise: Promise<void> }> = [];
  try {
    for (let i = 0; i < toolCalls.length; i++) {
      if (abortSignal.aborted) break;
      const tc = toolCalls[i];
      const willRunAlone = !canRunToolInParallel(tc, workspaceDir);
      if (willRunAlone && trackedParallel.length > 0) {
        await settleParallel(trackedParallel.splice(0, trackedParallel.length));
      }
      // Checked when a call's turn comes, because a change made before it in the batch counts
      const chk = guard.check(tc.name, tc.args);
      guardChecks.push(chk);
      if (!chk.repeated && !willRunAlone) {
        trackedParallel.push({ index: i, promise: runIndexed(i, tc, chk) });
      } else {
        if (trackedParallel.length > 0) {
          await settleParallel(trackedParallel.splice(0, trackedParallel.length));
        }
        if (abortSignal.aborted) break;
        try {
          await runIndexed(i, tc, chk);
        } catch (toolErr) {
          if (batchResults[i] === undefined) {
            batchResults[i] = `Error: ${toolErr instanceof Error ? toolErr.message : String(toolErr)}`;
          }
        }
      }
    }
    if (trackedParallel.length > 0) {
      await settleParallel(trackedParallel);
    }
  } finally {
    // Orphan tool_call guard: ensure every emitted tool_call has a matching tool result
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i];
      const raw = batchResults[i] ?? "[Aborted before tool execution completed]";
      const decoded = isMediaCapableTool(tc.name)
        ? decodeToolMediaResult(raw)
        : { text: raw, images: [] };
      extraMessages.push({
        role: "tool",
        tool_call_id: tc.id,
        name: tc.name,
        content: decoded.text,
        ...(decoded.images.length > 0 ? { _toolImages: decoded.images } : {}),
      });
    }
  }

  return guardChecks;
}
