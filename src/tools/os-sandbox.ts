import * as fs from "fs/promises";
import os from "os";
import process from "process";
import { detectPlatform } from "../platform";
import { SENSITIVE_HOME_REL_PATHS } from "./sandbox";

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

import { resolveSymlinkTarget } from "./sandbox";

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
  }

  return lines.join("\n");
}

/**
 * Wraps a shell command invocation in an OS-level sandbox when supported:
 * - macOS: `/usr/bin/sandbox-exec -p <profile> sh -c <cmd>`
 * - Linux: falls back to `sh -c` unless `bwrap` is explicitly available
 * - Windows / unrestricted: direct `sh -c`
 */
export async function wrapCommandWithOsSandbox(
  fullCmd: string,
  mode: OsSandboxMode,
  workspaceDir?: string,
  platform = detectPlatform(),
): Promise<SandboxedSpawnSpec> {
  if (mode === "unrestricted") {
    return { bin: "sh", args: ["-c", fullCmd], sandboxed: false, backend: "none" };
  }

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

  return { bin: "sh", args: ["-c", fullCmd], sandboxed: false, backend: "none" };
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
