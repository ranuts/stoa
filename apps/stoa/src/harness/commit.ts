import { createCommits } from "@stoa/core/commit";
import { run } from "process";
import { detectPlatform, userProgramEnv } from "../platform";
import { workCopies } from "./work-copy";

/** Hooks of the project may run its tests. */
const COMMIT_TIMEOUT_MS = 10 * 60_000;

export const commits = createCommits({
  run: async (program, args, env, cwd) => {
    if (detectPlatform() === "windows") return { code: null, stdout: "", stderr: `${program} is not available` };
    return run("/usr/bin/env", [...(await userProgramEnv()), ...env, program, ...args], { cwd, timeoutMs: COMMIT_TIMEOUT_MS });
  },
  projectOf: workCopies.projectOf,
});

export type Commits = typeof commits;
