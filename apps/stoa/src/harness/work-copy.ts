import { createWorkCopies } from "@stoa/core/work-copy";
import * as fs from "fs/promises";
import os from "os";
import { run } from "process";
import { detectPlatform, userProgramEnv } from "../platform";

export { folderInCopy, type MergeResult, type Project } from "@stoa/core/work-copy";

const GIT_TIMEOUT_MS = 120_000;

export const workCopies = createWorkCopies({
  homeDir: os.homedir(),
  git: async (args, env) => {
    // Without `env` there is no way to name another index, so there are no copies on Windows
    if (detectPlatform() === "windows") return { code: null, stdout: "", stderr: "git is not available" };
    return run("/usr/bin/env", [...(await userProgramEnv()), ...env, "git", ...args], { timeoutMs: GIT_TIMEOUT_MS });
  },
  exists: (path) => fs.exists(path).catch(() => false),
  sizeOf: (path) => fs.stat(path).then((s) => s.size, () => 0),
  readText: (path) => fs.readFile(path, "utf8"),
  makeDir: (path) => fs.mkdir(path, { recursive: true }),
  copyFile: async (from, to) => {
    const res = await run("/usr/bin/env", ["cp", "-p", from, to], { timeoutMs: GIT_TIMEOUT_MS });
    if (res.code !== 0) throw new Error(res.stderr.trim() || "cp failed");
  },
  deleteFile: (path) => fs.unlink(path),
  listDir: (path) => fs.readdir(path),
});

export type WorkCopies = typeof workCopies;
