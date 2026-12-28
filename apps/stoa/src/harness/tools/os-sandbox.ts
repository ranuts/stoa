import * as fs from "fs/promises";
import os from "os";
import process, { run } from "process";
import { detectPlatform } from "../../platform";
import { resolveSymlinkTarget, SENSITIVE_HOME_REL_PATHS } from "./sandbox";

export type OsSandboxMode = "readonly" | "workspace-write" | "unrestricted";

export interface SandboxedSpawnSpec {
  bin: string;
  args: string[];
  sandboxed: boolean;
  backend: "seatbelt" | "bwrap" | "none";
}

function escapeSeatbeltString(raw: string): string {
  return raw.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function expandMacPrivateAlias(p: string): string[] {
  const clean = p.trim();
  if (!clean) return [];
  if (clean.startsWith("/var/") || clean === "/var") return [clean, `/private${clean}`];
  if (clean.startsWith("/tmp/") || clean === "/tmp") return [clean, `/private${clean}`];
  if (clean.startsWith("/etc/") || clean === "/etc") return [clean, `/private${clean}`];
  return [clean];
}

async function canonicalizePath(p?: string | null): Promise<string | undefined> {
  const trimmed = p?.trim();
  if (!trimmed) return undefined;
  try {
    return (await resolveSymlinkTarget(trimmed)) ?? trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Generates a macOS Seatbelt (`sandbox-exec -p`) profile restricting file
 * writes to the bound workspace + temp dirs (`workspace-write`) or denying all
 * writes (`readonly`). Network and reads remain available for normal CLI tools.
 */
export function buildSeatbeltProfile(
  mode: OsSandboxMode,
  workspaceDir?: string,
  extraWritableDirs: string[] = [],
  canonicalOverrides?: { homeDir?: string; dataDir?: string },
): string {
  if (mode === "unrestricted") return "(version 1)(allow default)";

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
  ];

  // Block reads of sensitive credential containers and Stoa's own dataDir
  let homeDir = canonicalOverrides?.homeDir ?? "";
  if (!homeDir) {
    try {
      homeDir = os.homedir();
    } catch {
      // ignore
    }
  }
  const dataDir = canonicalOverrides?.dataDir ?? process.dataDir ?? "";
  const deniedReadSubpaths = [
    ...(homeDir ? SENSITIVE_HOME_REL_PATHS.map((rel) => `${homeDir}/${rel}`) : []),
    ...expandMacPrivateAlias(dataDir),
  ];
  for (const dir of Array.from(new Set(deniedReadSubpaths))) {
    lines.push(`(deny file-read* (subpath "${escapeSeatbeltString(dir)}"))`);
  }

  if (mode === "workspace-write") {
    const allowedSubpaths = [
      "/tmp",
      "/private/tmp",
      "/var/folders",
      "/private/var/folders",
      ...(workspaceDir?.trim() ? expandMacPrivateAlias(workspaceDir.trim()) : []),
      ...extraWritableDirs.flatMap(expandMacPrivateAlias),
    ];
    for (const dir of Array.from(new Set(allowedSubpaths))) {
      lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(dir)}"))`);
    }
    // Re-deny writes to sensitive credential dirs and Stoa dataDir AFTER workspace-write
    // (Seatbelt is last-match-wins, so binding $HOME as workspace must never allow writing ~/.ssh etc.)
    for (const dir of Array.from(new Set(deniedReadSubpaths))) {
      lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(dir)}"))`);
    }
  }

  return lines.join("\n");
}

const BWRAP_BIN = "/usr/bin/bwrap";
let bwrapUsable: Promise<boolean> | null = null;

/** bubblewrap may be installed yet refused by the kernel, so it has to be tried once. */
function canUseBwrap(): Promise<boolean> {
  bwrapUsable ??= run(BWRAP_BIN, ["--ro-bind", "/", "/", "--dev", "/dev", "/bin/true"])
    .then((res) => res.code === 0)
    .catch(() => false);
  return bwrapUsable;
}

/** Whether shell commands can be confined on this machine. */
export async function isOsSandboxAvailable(platform = detectPlatform()): Promise<boolean> {
  if (platform === "macos") return fs.exists("/usr/bin/sandbox-exec").catch(() => false);
  if (platform === "linux") return canUseBwrap();
  return false;
}

/**
 * Builds bubblewrap arguments with the same rules as the Seatbelt profile: the
 * filesystem is read-only except the workspace and `/tmp`, credentials are hidden.
 */
export function buildBwrapArgs(
  fullCmd: string,
  mode: Exclude<OsSandboxMode, "unrestricted">,
  workspaceDir: string | undefined,
  hidden: Array<{ path: string; isDirectory: boolean }>,
): string[] {
  const args = ["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev"];
  if (mode === "workspace-write") {
    args.push("--bind", "/tmp", "/tmp");
    if (workspaceDir?.trim()) args.push("--bind", workspaceDir.trim(), workspaceDir.trim());
  }
  for (const entry of hidden) {
    if (entry.isDirectory) args.push("--tmpfs", entry.path);
    else args.push("--ro-bind", "/dev/null", entry.path);
  }
  if (workspaceDir?.trim()) args.push("--chdir", workspaceDir.trim());
  return [...args, "/bin/sh", "-c", fullCmd];
}

async function existingCredentialPaths(
  homeDir: string,
  dataDir: string,
): Promise<Array<{ path: string; isDirectory: boolean }>> {
  const candidates = [
    ...(homeDir ? SENSITIVE_HOME_REL_PATHS.map((rel) => `${homeDir}/${rel}`) : []),
    ...(dataDir ? [dataDir] : []),
  ];
  const found: Array<{ path: string; isDirectory: boolean }> = [];
  for (const candidate of candidates) {
    const st = await fs.stat(candidate).catch(() => null);
    if (st) found.push({ path: candidate, isDirectory: st.isDirectory() });
  }
  return found;
}

/** `command` run inside `dir`, written for the platform's shell. */
export function shellCommandIn(dir: string, command: string, platform = detectPlatform()): string {
  // Windows PowerShell 5 has no `&&`
  return platform === "windows"
    ? `Set-Location -LiteralPath '${dir.replaceAll("'", "''")}' -ErrorAction Stop; ${command}`
    : `cd '${dir.replaceAll("'", "'\\''")}' && ${command}`;
}

/**
 * Wraps a shell command invocation in an OS-level sandbox when supported:
 * - macOS: `/usr/bin/sandbox-exec -p <profile> sh -c <cmd>`
 * - Linux: `bwrap`, when installed and permitted by the kernel
 * - otherwise: the system's shell directly, which `tool-loop` treats as high risk
 */
export async function wrapCommandWithOsSandbox(
  fullCmd: string,
  mode: OsSandboxMode,
  workspaceDir?: string,
  platform = detectPlatform(),
): Promise<SandboxedSpawnSpec> {
  const unconfined: SandboxedSpawnSpec = {
    ...(platform === "windows"
      ? { bin: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", fullCmd] }
      : { bin: "sh", args: ["-c", fullCmd] }),
    sandboxed: false,
    backend: "none",
  };
  if (mode === "unrestricted") return unconfined;

  if (platform === "macos") {
    const hasSeatbelt = await fs.exists("/usr/bin/sandbox-exec").catch(() => false);
    if (hasSeatbelt) {
      let rawHome = "";
      try {
        rawHome = os.homedir();
      } catch {
        // ignore
      }
      const [realWorkspace, realHome, realDataDir] = await Promise.all([
        canonicalizePath(workspaceDir),
        canonicalizePath(rawHome),
        canonicalizePath(process.dataDir),
      ]);
      const extraWritable =
        workspaceDir?.trim() && realWorkspace && realWorkspace !== workspaceDir.trim()
          ? [workspaceDir.trim()]
          : [];
      const profile = buildSeatbeltProfile(mode, realWorkspace ?? workspaceDir, extraWritable, {
        homeDir: realHome,
        dataDir: realDataDir,
      });
      return {
        bin: "/usr/bin/sandbox-exec",
        args: ["-p", profile, "/bin/sh", "-c", fullCmd],
        sandboxed: true,
        backend: "seatbelt",
      };
    }
  }

  if (platform === "linux" && (await canUseBwrap())) {
    let rawHome = "";
    try {
      rawHome = os.homedir();
    } catch {
      // No home folder means there are no user credentials to hide.
    }
    const [realWorkspace, realHome, realDataDir] = await Promise.all([
      canonicalizePath(workspaceDir),
      canonicalizePath(rawHome),
      canonicalizePath(process.dataDir),
    ]);
    const hidden = await existingCredentialPaths(realHome ?? "", realDataDir ?? "");
    return {
      bin: BWRAP_BIN,
      args: buildBwrapArgs(fullCmd, mode, realWorkspace, hidden),
      sandboxed: true,
      backend: "bwrap",
    };
  }

  return unconfined;
}

/**
 * Detects whether a shell command failure was caused by OS sandbox write denial
 * so the agent or user can decide to retry with elevated approval.
 */
export function isSandboxPermissionDenied(output: string): boolean {
  const lower = output.toLowerCase();
  return (
    lower.includes("operation not permitted") ||
    lower.includes("read-only file system") ||
    lower.includes("sandbox-exec")
  );
}
