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

// Where a command name can start: the line, after a separator, or inside quotes / $(…) passed to
// another shell, optionally behind wrappers such as `env`, `xargs` or `VAR=1`, or a path prefix.
// Shell words and wrappers that put the command right after their own dash options
const PLAIN_PREFIX =
  "(?:(?:(?:/[^\\s]*/)?(?:command|builtin|nohup|time|setsid)|if|elif|while|until|then|do|else)\\b(?:\\s+-\\S+)*|!|\\w+=\\S*)\\s+";
// These also take values before the command (`xargs -n 1 rm`, `timeout 5 rm`)
const VALUE_PREFIX =
  "(?:/[^\\s]*/)?(?:env|exec|timeout|nice|ionice|stdbuf|caffeinate|xargs|watch|parallel)\\b(?:\\s+-\\S+)*(?:\\s+[^\\s;&|]+){0,6}?\\s+";
const CMD_START = `(?:^|[;&|\\n\\r\`("'{)])[^\\S\\n\\r]*(?:${PLAIN_PREFIX})*(?:${VALUE_PREFIX}(?:${PLAIN_PREFIX})*){0,4}(?:/[^\\s]*/)?`;
const ARGS = "[^;&|\\n]*";

const HIGH_RISK_COMMANDS = [
  "(?:sudo|doas|mkfs(?:\\.\\w+)?|shutdown|reboot|halt|poweroff|shred|truncate|eval)(?=$|[\\s;&|<>()\"'`}])",
  `rm\\s${ARGS}(?:-\\w*r|--recursive)`,
  "dd\\s+(?:if|of)=",
  `find\\s${ARGS}\\s-(?:delete|exec|execdir|ok|okdir)\\b`,
  "chmod\\s+(?:-R\\s+)?0?777\\b",
  `(?:chmod|chown)\\s${ARGS}(?:-\\w*R|--recursive)`,
  "diskutil\\s+(?:erase|partition|apfs\\s+delete)",
  "crontab\\s+-r",
  `git\\s${ARGS}\\breset\\s${ARGS}--hard`,
  `git\\s${ARGS}\\bclean\\s${ARGS}(?:-\\w*f|--force)`,
  `git\\s${ARGS}\\bpush\\b${ARGS}\\s(?:--force|--delete|--mirror|-\\w*[fd]\\b|[+:]\\S)`,
  `git\\s${ARGS}\\bbranch\\s${ARGS}(?:-\\w*D|--delete)`,
  `git\\s${ARGS}\\bcheckout\\s(?:${ARGS}\\s)?(?:--|\\.|-f)(?:\\s|$)`,
  `git\\s${ARGS}\\b(?:restore|filter-branch|filter-repo)\\b`,
  `git\\s${ARGS}\\bstash\\s+(?:drop|clear)`,
  `(?:curl|wget|base64)\\b[^\\n]*\\|\\s*(?:/[^\\s]*/)?(?:(?:ba|z|da)?sh|python3?|node|perl|ruby|bun)\\b`,
];
const HIGH_RISK_SHELL_RE = new RegExp(`${CMD_START}(?:${HIGH_RISK_COMMANDS.join("|")})`, "i");
// Matching grows with the square of the length on hostile input; a command this long deserves a look anyway
const MAX_CHECKED_COMMAND_CHARS = 4000;

function isHighRiskCommand(cmd: string): boolean {
  if (cmd.length > MAX_CHECKED_COMMAND_CHARS || HIGH_RISK_SHELL_RE.test(cmd)) return true;
  // The shell runs `'rm'` and `\rm` like `rm`
  const unquoted = cmd.replace(/(["'])([\w./-]+)\1/g, "$2").replace(/\\(?=[a-z])/gi, "");
  return unquoted !== cmd && HIGH_RISK_SHELL_RE.test(unquoted);
}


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
 * Computes a session approval key. For `run_shell` it covers only the exact
 * command that was shown, because harmless binaries turn unsafe through their
 * arguments (`cat <any path>`, `rg --pre sh`, `git diff --output=…`). Returns
 * `null` for calls that must ALWAYS prompt individually.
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
          return { key: `run_shell:${cmd}`, label: cmd };
        }
        return { key: null, label: "" };
      }
      if (firstToken && SAFE_SESSION_SHELL_BINS.has(firstToken)) {
        return { key: `run_shell:${cmd}`, label: cmd };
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
      if (isHighRiskCommand(cmd)) {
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
  writtenContent?: string;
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
    if (await fs.exists(realPath)) {
      const prev = await fs.readFile(realPath, "utf8");
      // Text that does not survive a UTF-8 round trip cannot be restored faithfully.
      if (prev.includes("\uFFFD")) return;
      fileBackups.set(toolCallId, { fullPath: realPath, existed: true, previousContent: prev });
    } else {
      fileBackups.set(toolCallId, { fullPath: realPath, existed: false });
    }
    backupVersion.update((v) => v + 1);
  } catch {
    // No snapshot means no undo button; guessing "new file" here would let undo delete it.
  }
}

/** Remembers what the tool wrote, so undo can tell whether the file was edited since. */
export async function recordWrittenContent(toolCallId: string): Promise<void> {
  const entry = fileBackups.get(toolCallId);
  if (!entry) return;
  entry.writtenContent = await fs.readFile(entry.fullPath, "utf8").catch(() => undefined);
}

export function hasUndoableBackup(toolCallId: string): boolean {
  backupVersion();
  const entry = fileBackups.get(toolCallId);
  return Boolean(entry && !entry.undone);
}

/** What the file held before a write; null when it is new or no snapshot was taken. */
export function contentBeforeWrite(toolCallId: string): string | null {
  return fileBackups.get(toolCallId)?.previousContent ?? null;
}

/** Restores the pre-write file state (or removes a newly created file). */
export async function undoFileWrite(toolCallId: string): Promise<{ ok: boolean; message: string }> {
  const entry = fileBackups.get(toolCallId);
  if (!entry || entry.undone) {
    return { ok: false, message: "No backup available to undo" };
  }
  try {
    const current = await fs.readFile(entry.fullPath, "utf8").catch(() => undefined);
    if (entry.writtenContent !== undefined && current !== entry.writtenContent) {
      return { ok: false, message: "File changed after this edit, so it was not undone" };
    }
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
