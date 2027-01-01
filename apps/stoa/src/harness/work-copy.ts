import { createWorkCopies } from "@stoa/core/work-copy";
import * as fs from "fs/promises";
import { run } from "process";
import { escapePsSingle } from "../keychain";
import { detectPlatform, safeHomedir, userProgramEnv } from "../platform";

export { folderInCopy, type MergeResult, type Project } from "@stoa/core/work-copy";

const GIT_TIMEOUT_MS = 120_000;

/**
 * Quotes one argv element for Win32 `CommandLineToArgvW` so empty strings,
 * whitespace, embedded quotes, and trailing backslashes survive PowerShell 5.1.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg.length === 0) return '""';
  if (!/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

export function buildWindowsProcessScript(
  program: string,
  args: string[],
  env: string[],
  cwd?: string,
): string {
  const envLines = env
    .map((entry) => {
      const eq = entry.indexOf("=");
      if (eq <= 0) return "";
      const key = entry.slice(0, eq).replace(/[^A-Za-z0-9_]/g, "");
      if (!key) return "";
      return `$psi.EnvironmentVariables['${key}'] = '${escapePsSingle(entry.slice(eq + 1))}'`;
    })
    .filter(Boolean);
  const argLine = args.map(quoteWindowsArg).join(" ");
  return [
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$psi = New-Object System.Diagnostics.ProcessStartInfo",
    `$psi.FileName = '${escapePsSingle(program)}'`,
    `$psi.Arguments = '${escapePsSingle(argLine)}'`,
    ...(cwd ? [`$psi.WorkingDirectory = '${escapePsSingle(cwd)}'`] : []),
    "$psi.UseShellExecute = $false",
    "$psi.RedirectStandardOutput = $true",
    "$psi.RedirectStandardError = $true",
    "$psi.StandardOutputEncoding = [Text.Encoding]::UTF8",
    "$psi.StandardErrorEncoding = [Text.Encoding]::UTF8",
    ...envLines,
    "$p = [System.Diagnostics.Process]::Start($psi)",
    "$errTask = $p.StandardError.ReadToEndAsync()",
    "$out = $p.StandardOutput.ReadToEnd()",
    "$err = $errTask.GetAwaiter().GetResult()",
    "$p.WaitForExit()",
    "if ($out) { [Console]::Out.Write($out) }",
    "if ($err) { [Console]::Error.Write($err) }",
    "exit $p.ExitCode",
  ].join("; ");
}

export function runWindowsProgramWithEnv(
  program: string,
  args: string[],
  env: string[],
  opts: { cwd?: string; timeoutMs: number },
) {
  const script = buildWindowsProcessScript(program, args, env, opts.cwd);
  return run("powershell.exe", ["-NoProfile", "-Command", script], opts);
}

export const workCopies = createWorkCopies({
  homeDir: safeHomedir(),
  git: async (args, env) => {
    if (detectPlatform() === "windows") {
      return runWindowsProgramWithEnv("git.exe", args, env, { timeoutMs: GIT_TIMEOUT_MS });
    }
    return run("/usr/bin/env", [...(await userProgramEnv()), ...env, "git", ...args], { timeoutMs: GIT_TIMEOUT_MS });
  },
  exists: (path) => fs.exists(path).catch(() => false),
  sizeOf: (path) => fs.stat(path).then((s) => s.size, () => 0),
  readText: (path) => fs.readFile(path, "utf8"),
  makeDir: (path) => fs.mkdir(path, { recursive: true }),
  copyFile: async (from, to) => {
    if (detectPlatform() === "windows") {
      const res = await run(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Copy-Item -LiteralPath '${escapePsSingle(from)}' -Destination '${escapePsSingle(to)}' -Force`,
        ],
        { timeoutMs: GIT_TIMEOUT_MS },
      );
      if (res.code !== 0) throw new Error(res.stderr.trim() || "Copy-Item failed");
      return;
    }
    const res = await run("/usr/bin/env", ["cp", "-p", from, to], { timeoutMs: GIT_TIMEOUT_MS });
    if (res.code !== 0) throw new Error(res.stderr.trim() || "cp failed");
  },
  deleteFile: (path) => fs.unlink(path),
  listDir: (path) => fs.readdir(path),
});

export type WorkCopies = typeof workCopies;
