import { run } from "process";
import { detectPlatform, windowsPsExec } from "./platform";

export interface GitWorkspaceSummary {
  branch: string;
  dirtyCount: number;
}

const CACHE_TTL_MS = 10_000;
const cache = new Map<string, { at: number; value: GitWorkspaceSummary | null }>();
const inflight = new Map<string, Promise<GitWorkspaceSummary | null>>();

/** Builds hardened git arguments that avoid optional index locks and untrusted repo config RCE. */
export function buildGitSummaryArgs(cleanDir: string, plat: string): string[] {
  const nullHooks = plat === "windows" ? "NUL" : "/dev/null";
  return [
    "--no-optional-locks",
    "-C",
    cleanDir,
    "-c",
    "core.fsmonitor=false",
    "-c",
    `core.hooksPath=${nullHooks}`,
    "status",
    "--porcelain=v1",
    "-b",
  ];
}

/** Parses `git status --porcelain=v1 -b` stdout into branch name and dirty entry count. */
export function parseGitPorcelainSummary(stdout: string): GitWorkspaceSummary | null {
  const lines = stdout.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0 || !lines[0].startsWith("## ")) return null;
  const header = lines[0].slice(3).trim();
  let branch = header;
  if (branch.startsWith("No commits yet on ")) {
    branch = branch.slice("No commits yet on ".length);
  } else if (branch.startsWith("HEAD (no branch)")) {
    branch = "HEAD";
  } else {
    const dotIdx = branch.indexOf("...");
    if (dotIdx >= 0) branch = branch.slice(0, dotIdx);
  }
  branch = branch.trim();
  if (!branch) return null;
  return { branch, dirtyCount: Math.max(0, lines.length - 1) };
}

/**
 * Lightweight cached Git branch + dirty-file summary for the desktop Status Strip.
 * Routes through `/usr/bin/env` (Unix) / PowerShell single-quoted exec (Windows) so
 * packaged NSH apps work safely via OTA without `cmd.exe` injection or `core.fsmonitor` RCE.
 */
export async function readGitWorkspaceSummary(
  dir: string,
  opts?: { force?: boolean },
): Promise<GitWorkspaceSummary | null> {
  const cleanDir = dir.trim();
  if (!cleanDir) return null;
  const plat = detectPlatform();
  if (plat === "ios" || plat === "android") return null;

  const now = Date.now();
  const cached = cache.get(cleanDir);
  if (!opts?.force && cached && now - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }
  if (!opts?.force) {
    const existing = inflight.get(cleanDir);
    if (existing) return existing;
  }

  const gitArgs = buildGitSummaryArgs(cleanDir, plat);
  let task!: Promise<GitWorkspaceSummary | null>;
  task = (async (): Promise<GitWorkspaceSummary | null> => {
    try {
      const exec =
        plat === "windows"
          ? windowsPsExec("git", gitArgs)
          : { cmd: "/usr/bin/env", args: ["LC_ALL=C", "GIT_OPTIONAL_LOCKS=0", "git", ...gitArgs] };
      const res = await run(exec.cmd, exec.args, { timeoutMs: 2500 });
      const parsed = res.code === 0 ? parseGitPorcelainSummary(res.stdout) : null;
      cache.set(cleanDir, { at: Date.now(), value: parsed });
      return parsed;
    } catch {
      cache.set(cleanDir, { at: Date.now(), value: null });
      return null;
    } finally {
      if (inflight.get(cleanDir) === task) {
        inflight.delete(cleanDir);
      }
    }
  })();

  inflight.set(cleanDir, task);
  return task;
}
