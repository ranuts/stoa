import { createWorkCopies } from "@stoa/core/work-copy";
import * as fs from "fs/promises";
import os from "os";
import { run } from "process";
import { escapePsSingle } from "../keychain";
import { detectPlatform, userProgramEnv } from "../platform";

export { folderInCopy, type MergeResult, type Project } from "@stoa/core/work-copy";

const GIT_TIMEOUT_MS = 120_000;

export function runWindowsProgramWithEnv(
  program: string,
  args: string[],
  env: string[],
  opts: { cwd?: string; timeoutMs: number },
) {
  const envLines = env
    .map((entry) => {
      const eq = entry.indexOf("=");
      if (eq <= 0) return "";
      const key = entry.slice(0, eq).replace(/[^A-Za-z0-9_]/g, "");
      if (!key) return "";
      return `$env:${key} = '${escapePsSingle(entry.slice(eq + 1))}'`;
    })
    .filter(Boolean);
  const psArgs = args.map((a) => `'${escapePsSingle(a)}'`).join(", ");
  const script = [
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8",
    ...envLines,
    `& '${escapePsSingle(program)}' ${psArgs ? `@(${psArgs})` : ""}`,
    "exit $LASTEXITCODE",
  ].join("; ");
  return run("powershell.exe", ["-NoProfile", "-Command", script], opts);
}

export const workCopies = createWorkCopies({
  homeDir: os.homedir(),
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
