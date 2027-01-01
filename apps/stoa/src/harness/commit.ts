import { createCommits } from "@stoa/core/commit";
import { run } from "process";
import { detectPlatform, userProgramEnv } from "../platform";
import { runWindowsProgramWithEnv, workCopies } from "./work-copy";

/** Hooks of the project may run its tests. */
const COMMIT_TIMEOUT_MS = 10 * 60_000;

export const commits = createCommits({
  run: async (program, args, env, cwd) => {
    if (detectPlatform() === "windows") {
      const exe = program.endsWith(".exe") ? program : `${program}.exe`;
      return runWindowsProgramWithEnv(exe, args, env, { cwd, timeoutMs: COMMIT_TIMEOUT_MS });
    }
    return run("/usr/bin/env", [...(await userProgramEnv()), ...env, program, ...args], { cwd, timeoutMs: COMMIT_TIMEOUT_MS });
  },
  projectOf: workCopies.projectOf,
});

export type Commits = typeof commits;
