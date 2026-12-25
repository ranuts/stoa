import * as fs from "fs/promises";
import os from "os";
import process from "process";
import { detectPlatform } from "../platform";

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

/**
 * Generates a macOS Seatbelt (`sandbox-exec -p`) profile restricting file
 * writes to the bound workspace + temp dirs (`workspace-write`) or denying all
 * writes (`readonly`). Network and reads remain available for normal CLI tools.
 */
export function buildSeatbeltProfile(
  mode: OsSandboxMode,
  workspaceDir?: string,
  extraWritableDirs: string[] = [],
): string {
  if (mode === "unrestricted") return "(version 1)(allow default)";

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
  ];

  // Block reads of sensitive credential containers and Stoa's own dataDir
  let homeDir = "";
  try {
    homeDir = os.homedir();
  } catch {
    // ignore
  }
  const deniedReadSubpaths = [
    ...(homeDir
      ? [
          `${homeDir}/.ssh`,
          `${homeDir}/.aws`,
          `${homeDir}/.gnupg`,
          `${homeDir}/.kube`,
          `${homeDir}/.azure`,
          `${homeDir}/.docker`,
          `${homeDir}/.config/gh`,
          `${homeDir}/.config/gcloud`,
          `${homeDir}/.netrc`,
          `${homeDir}/.npmrc`,
          `${homeDir}/.pypirc`,
          `${homeDir}/.git-credentials`,
          `${homeDir}/Library/Keychains`,
          `${homeDir}/Library/Application Support/Google/Chrome`,
          `${homeDir}/Library/Cookies`,
          `${homeDir}/Library/Mail`,
          `${homeDir}/Library/Messages`,
        ]
      : []),
    ...(process.dataDir ? [process.dataDir] : []),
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
      ...(workspaceDir?.trim() ? [workspaceDir.trim()] : []),
      ...extraWritableDirs.filter(Boolean),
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
      const profile = buildSeatbeltProfile(mode, workspaceDir);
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
