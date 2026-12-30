import type { ApprovalOutcome, ApprovalRequest } from "./";
import { capApprovalText } from "./hitl";

export interface PendingApprovalState {
  id: string;
  /** The thread that asks. */
  sessionId: string;
  req: ApprovalRequest;
  resolve: (outcome: ApprovalOutcome) => void;
}

export interface PendingAskUserState {
  id: string;
  sessionId: string;
  question: string;
  options: string[];
  /** `isMessage`: typed in the message field, so it is not lost when the question is gone. */
  resolve: (answer: string, isMessage?: boolean) => void;
}

/**
 * Formats a human-readable preview of a mutating tool call's arguments
 * for the approval dialog.
 */
export function formatApprovalDetail(name: string, raw: string): string {
  return capApprovalText(approvalDetail(name, raw));
}

function approvalDetail(name: string, raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (name === "run_shell") return `$ ${String(parsed.command ?? "")}`;
    if (name === "run_applescript") return String(parsed.script ?? "");
    if (name === "open_app_or_url") return `open ${String(parsed.target ?? "")}`;
    if (name === "write_text_file") {
      const p = String(parsed.path ?? "");
      const c = String(parsed.content ?? "");
      return `File: ${p} (${c.split(/\r?\n/).length} lines, ${c.length} bytes)\n\n${c}`;
    }
    if (name === "edit_file") {
      const p = String(parsed.path ?? "");
      const marked = (text: unknown, mark: string) =>
        String(text ?? "").split(/\r?\n/).map((l) => `${mark} ${l}`).join("\n");
      return `Edit: ${p}\n\n${marked(parsed.old_str, "-")}\n${marked(parsed.new_str, "+")}`;
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    // Malformed arguments are shown as they came.
    return raw;
  }
}
