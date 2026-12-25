import * as fs from "fs/promises";
import { signal } from "nsh";
import path from "path";
import {
  isSensitivePath,
  normalizePosixPath,
  resolveSymlinkTarget,
  resolveToolPath,
} from "./tools/sandbox";

export type RiskLevel = "normal" | "high";

export interface ToolRiskAssessment {
  level: RiskLevel;
  reason?: string;
}

const HIGH_RISK_SHELL_RE =
  /(^|[;&|\n\r]\s*)(?:env\s+)?(?:\/[^\s]*\/)?(sudo\b|rm\s+[^\n]*(-[^\n]*r[^\n]*f|-[^\n]*f[^\n]*r|-r\s+-f|-f\s+-r|--recursive[^\n]*--force|--force[^\n]*--recursive)|mkfs\b|dd\s+if=|shutdown\b|reboot\b|chmod\s+(-R\s+)?777\b|curl\b[^\n]*\|\s*(?:\/[^\s]*\/)?((ba|z)?sh|python3?|node)\b|wget\b[^\n]*\|\s*(?:\/[^\s]*\/)?((ba|z)?sh|python3?|node)\b)/i;

const SHELL_METACHAR_RE = /[;&|$`()<>\n\r]/;

/**
 * Only explicitly safe read-only shell commands (or safe git subcommands) may
 * be granted session-wide approval (`allow-session`). Interpreters, network
 * tools, and exec-capable binaries (`find`, `xargs`, `git -c`, `python3`, etc.)
 * must always prompt individually.
 */
const SAFE_SESSION_SHELL_BINS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "echo",
  "which",
  "uname",
  "date",
  "whoami",
  "tree",
  "stat",
  "file",
]);

const SAFE_GIT_SUBCOMMANDS = new Set(["status", "diff", "log", "branch", "show", "rev-parse"]);

/**
 * Computes a fine-grained session approval key so allowing `ls` or `git status`
 * in `run_shell` never silently auto-approves `rm`, `curl`, `find -exec`, or
 * compound commands. Returns `null` for high-risk, interpreter, or compound
 * calls that must ALWAYS prompt individually.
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
  if (toolName === "run_applescript" || toolName === "open_app_or_url") {
    return { key: null, label: "" };
  }
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (toolName === "run_shell") {
      const cmd = String(parsed.command ?? "").trim();
      if (!cmd || SHELL_METACHAR_RE.test(cmd)) {
        return { key: null, label: "" };
      }
      const tokens = cmd.split(/\s+/);
      const firstToken = tokens[0]?.replace(/^.*\//, "") ?? "";
      if (firstToken === "git") {
        const sub = tokens[1] ?? "";
        if (SAFE_GIT_SUBCOMMANDS.has(sub)) {
          return { key: `run_shell:git ${sub}`, label: `git ${sub}` };
        }
        return { key: null, label: "" };
      }
      if (firstToken && SAFE_SESSION_SHELL_BINS.has(firstToken)) {
        return { key: `run_shell:${firstToken}`, label: firstToken };
      }
      return { key: null, label: "" };
    }
    if (toolName === "write_text_file" || toolName === "edit_file") {
      if (!workspaceDir) {
        return { key: null, label: "" };
      }
      const p = String(parsed.path ?? "").trim();
      const resolved = p ? resolveToolPath(p, workspaceDir) : normalizePosixPath(workspaceDir);
      const normWs = normalizePosixPath(workspaceDir);
      const dir = path.dirname(resolved);
      return { key: `file_write:${dir}`, label: dir === normWs ? "workspace" : dir };
    }
  } catch {
    // fall through
  }
  return { key: toolName, label: toolName };
}

/**
 * Classifies whether a mutating tool call is high-risk (destructive shell
 * command, arbitrary browser JS execution, unsandboxed AppleScript, or writing
 * outside the bound workspace).
 */
export function assessToolRisk(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): ToolRiskAssessment {
  if (toolName === "chrome__evaluate_script") {
    return { level: "high", reason: "Executes arbitrary JavaScript inside a logged-in Chrome tab" };
  }
  if (toolName === "run_applescript") {
    return { level: "high", reason: "Executes unsandboxed macOS AppleScript outside Seatbelt" };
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
      const target = String(parsed.path ?? "").trim();
      if (target) {
        const resolvedRoot = normalizePosixPath(workspaceDir);
        const resolvedTarget = resolveToolPath(target, workspaceDir);
        const isWin = /^[A-Z]:\//.test(resolvedRoot) || /^[A-Z]:\//.test(resolvedTarget);
        const a = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
        const b = isWin ? resolvedRoot.toLowerCase() : resolvedRoot;
        if (a !== b && !a.startsWith(`${b}/`)) {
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
    const fullPath = resolveToolPath(rawPath, workspaceDir);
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
const backupVersion = signal(0);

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
    const fullPath = resolveToolPath(rawPath, workspaceDir);
    const realPath = await resolveSymlinkTarget(fullPath);
    try {
      const prev = await fs.readFile(realPath, "utf8");
      fileBackups.set(toolCallId, { fullPath: realPath, existed: true, previousContent: prev });
    } catch {
      fileBackups.set(toolCallId, { fullPath: realPath, existed: false });
    }
    backupVersion.update((v) => v + 1);
  } catch {
    // ignore
  }
}

export function hasUndoableBackup(toolCallId: string): boolean {
  backupVersion();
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
    backupVersion.update((v) => v + 1);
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
