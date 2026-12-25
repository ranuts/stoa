import * as fs from "fs/promises";
import path from "path";
import { isSensitivePath, resolveSymlinkTarget } from "./tools/sandbox";

export type RiskLevel = "normal" | "high";

export interface ToolRiskAssessment {
  level: RiskLevel;
  reason?: string;
}

const HIGH_RISK_SHELL_RE =
  /(^|[;&|\n\r]\s*)(?:\/[^\s]*\/)?(sudo\b|rm\s+[^\n]*(-[^\n]*r[^\n]*f|-[^\n]*f[^\n]*r|-r\s+-f|-f\s+-r)|mkfs\b|dd\s+if=|shutdown\b|reboot\b|chmod\s+-R\s+777|curl\b[^\n]*\|\s*(?:\/[^\s]*\/)?((ba|z)?sh|python3?|node)\b|wget\b[^\n]*\|\s*(?:\/[^\s]*\/)?((ba|z)?sh|python3?|node)\b)/i;

const SHELL_METACHAR_RE = /[;&|$`()<>\n\r]/;

/**
 * Computes a fine-grained session approval key so allowing `git` in `run_shell`
 * never silently auto-approves `rm`, `curl`, or compound commands. Returns `null`
 * for high-risk or compound calls that must ALWAYS prompt individually.
 */
export function approvalScopeKey(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): { key: string | null; label: string } {
  const risk = assessToolRisk(toolName, rawArgs, workspaceDir);
  if (risk.level === "high") {
    return { key: null, label: "" };
  }
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (toolName === "run_shell") {
      const cmd = String(parsed.command ?? "").trim();
      if (!cmd || SHELL_METACHAR_RE.test(cmd)) {
        return { key: null, label: "" };
      }
      const firstToken = cmd.split(/\s+/)[0]?.replace(/^.*\//, "") ?? "";
      if (firstToken && /^[a-zA-Z0-9._-]+$/.test(firstToken)) {
        return { key: `run_shell:${firstToken}`, label: firstToken };
      }
      return { key: null, label: "" };
    }
    if (toolName === "write_text_file" || toolName === "edit_file") {
      if (!workspaceDir) {
        return { key: null, label: "" };
      }
      const p = String(parsed.path ?? "").trim();
      const resolved = p ? path.resolve(workspaceDir, p) : path.resolve(workspaceDir);
      const dir = path.dirname(resolved);
      return { key: `file_write:${dir}`, label: dir === path.resolve(workspaceDir) ? "workspace" : dir };
    }
  } catch {
    // fall through
  }
  return { key: toolName, label: toolName };
}

/**
 * Classifies whether a mutating tool call is high-risk (destructive shell
 * command, arbitrary browser JS execution, or writing outside the bound workspace).
 */
export function assessToolRisk(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): ToolRiskAssessment {
  if (toolName === "chrome__evaluate_script") {
    return { level: "high", reason: "Executes arbitrary JavaScript inside a logged-in Chrome tab" };
  }
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (toolName === "run_shell") {
      const cmd = String(parsed.command ?? "");
      if (HIGH_RISK_SHELL_RE.test(cmd)) {
        return { level: "high", reason: "Destructive or privileged shell command" };
      }
    }
    if (toolName === "write_text_file" || toolName === "edit_file") {
      if (!workspaceDir) {
        return { level: "high", reason: "Writes to local filesystem without a bound workspace" };
      }
      const target = String(parsed.path ?? "");
      if (target) {
        const resolvedRoot = path.resolve(workspaceDir);
        const resolvedTarget = path.resolve(workspaceDir, target);
        if (
          resolvedTarget !== resolvedRoot &&
          !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)
        ) {
          return { level: "high", reason: "Writes outside bound workspace folder" };
        }
      }
    }
  } catch {
    // ignore malformed args
  }
  return { level: "normal" };
}

/**
 * Produces a compact unified-style `- / +` preview when overwriting an existing
 * file, or a clean new-file preview when creating one.
 */
export function buildLineDiff(oldText: string, newText: string, maxLines = 18): string {
  const oldLines = oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);
  const out: string[] = [];

  // Trim common prefix & suffix to focus on the changed region
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }
  let endOld = oldLines.length - 1;
  let endNew = newLines.length - 1;
  while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) {
    endOld--;
    endNew--;
  }

  if (start > 0) out.push(`  … (${start} unchanged lines)`);
  for (let i = start; i <= endOld && out.length < maxLines; i++) {
    out.push(`- ${oldLines[i]}`);
  }
  for (let i = start; i <= endNew && out.length < maxLines; i++) {
    out.push(`+ ${newLines[i]}`);
  }
  const remaining = Math.max(0, endOld - start + 1 + (endNew - start + 1) - (out.length - (start > 0 ? 1 : 0)));
  if (remaining > 0) out.push(`  … (+${remaining} more changed lines)`);
  return out.join("\n");
}

export async function buildWriteFileDiffPreview(
  rawArgs: string,
  workspaceDir?: string,
): Promise<string | null> {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    const rawPath = String(parsed.path ?? "").trim();
    if (!rawPath) return null;
    if (typeof parsed.old_str === "string" && typeof parsed.new_str === "string") {
      const diff = buildLineDiff(parsed.old_str, parsed.new_str, 18);
      return `Edit: ${rawPath}\n\n${diff}`;
    }
    const newContent = String(parsed.content ?? "");
    const fullPath = workspaceDir ? path.resolve(workspaceDir, rawPath) : rawPath;
    const lines = newContent.split(/\r?\n/).length;
    const realTarget = await resolveSymlinkTarget(fullPath);
    if (isSensitivePath(realTarget)) {
      return `Blocked sensitive target: ${rawPath} (${lines} lines, ${newContent.length} bytes)`;
    }
    try {
      const oldContent = await fs.readFile(realTarget, "utf8");
      const diff = buildLineDiff(oldContent, newContent);
      return `Modify: ${rawPath} (${lines} lines, ${newContent.length} bytes)\n\n${diff}`;
    } catch {
      return `Create: ${rawPath} (${lines} lines, ${newContent.length} bytes)\n\n${newContent.slice(0, 480)}${newContent.length > 480 ? "\n…" : ""}`;
    }
  } catch {
    return null;
  }
}

interface FileBackupEntry {
  fullPath: string;
  existed: boolean;
  previousContent?: string;
  undone?: boolean;
}

const fileBackups = new Map<string, FileBackupEntry>();

/** Captures a pre-write snapshot so `write_text_file` can be undone in 1 click. */
export async function captureWriteBackup(
  toolCallId: string,
  rawArgs: string,
  workspaceDir?: string,
): Promise<void> {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    const rawPath = String(parsed.path ?? "").trim();
    if (!rawPath) return;
    const fullPath = workspaceDir ? path.resolve(workspaceDir, rawPath) : rawPath;
    try {
      const prev = await fs.readFile(fullPath, "utf8");
      fileBackups.set(toolCallId, { fullPath, existed: true, previousContent: prev });
    } catch {
      fileBackups.set(toolCallId, { fullPath, existed: false });
    }
  } catch {
    // ignore
  }
}

export function hasUndoableBackup(toolCallId: string): boolean {
  const entry = fileBackups.get(toolCallId);
  return Boolean(entry && !entry.undone);
}

/** Restores the pre-write file state (or removes a newly created file). */
export async function undoFileWrite(toolCallId: string): Promise<{ ok: boolean; message: string }> {
  const entry = fileBackups.get(toolCallId);
  if (!entry || entry.undone) {
    return { ok: false, message: "No backup available to undo" };
  }
  try {
    if (entry.existed) {
      await fs.writeFile(entry.fullPath, entry.previousContent ?? "");
    } else {
      await fs.unlink(entry.fullPath);
    }
    entry.undone = true;
    const name = path.basename(entry.fullPath);
    return {
      ok: true,
      message: entry.existed ? `Restored ${name}` : `Removed newly created ${name}`,
    };
  } catch (err) {
    return {
      ok: false,
      message: `Undo failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
