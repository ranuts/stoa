import * as fs from "fs/promises";
import { expect, test } from "nsh/test";
import { firstExecutable } from "./inference/engine";
import nshConfig from "../nsh.json";
import {
  engineCommand,
  findLlamaServer,
  forgetLlamaServer,
  getRuntimeBinDir,
  llamaServerToStart,
} from "./runtime-installer";

const HOMEBREW = "/opt/homebrew/bin/llama-server";

/** A Mac on which only these programs start; it counts how often one is tried. */
function mac(installed: string[]) {
  const host = {
    platform: "macos" as const,
    tries: 0,
    answers: async (bin: string) => {
      host.tries++;
      return installed.includes(bin);
    },
    hasOwnEngine: async () => false,
  };
  return host;
}

test("the llama-server Homebrew installed is started by the path that Settings reports", async () => {
  forgetLlamaServer();
  const host = mac([HOMEBREW]);
  expect(await findLlamaServer(host)).toBe(HOMEBREW);
  expect(await llamaServerToStart(host)).toBe(HOMEBREW);
  expect(engineCommand(HOMEBREW, ["--port", "1"], "macos")).toEqual({ cmd: HOMEBREW, args: ["--port", "1"] });
  // The engine that Stoa installed comes first
  const own = `${getRuntimeBinDir()}/llama-server`;
  expect(await findLlamaServer(mac([own, HOMEBREW]))).toBe(own);
  forgetLlamaServer();
});

test("a found engine is not looked for at every start, a missing one is", async () => {
  forgetLlamaServer();
  const none = mac([]);
  expect(await llamaServerToStart(none)).toBe("llama-server");
  const later = mac([HOMEBREW]);
  expect(await llamaServerToStart(later)).toBe(HOMEBREW);
  const tries = later.tries;
  expect(await llamaServerToStart(later)).toBe(HOMEBREW);
  expect(later.tries).toBe(tries);
  forgetLlamaServer();
  expect(await llamaServerToStart(none)).toBe("llama-server");
});

test("the engine Stoa downloaded is started although it answers too slowly", async () => {
  forgetLlamaServer();
  const slow = { ...mac([]), hasOwnEngine: async () => true };
  expect(await llamaServerToStart(slow)).toBe(`${getRuntimeBinDir()}/llama-server`);
  forgetLlamaServer();
});

test("every engine path is started by a program the app may execute", () => {
  const granted = new Set(nshConfig.capabilities.process.execute);
  const paths = [
    `${getRuntimeBinDir()}/llama-server`,
    HOMEBREW,
    "/usr/bin/llama-server",
    "/Users/u/Applications/Stoa.app/Contents/Resources/bin/llama-server",
    "/opt/homebrew/bin/fermion",
    "/usr/bin/fermion",
    "/opt/homebrew/bin/mlx_lm.server",
  ];
  for (const path of paths) expect(granted.has(engineCommand(path, [], "macos").cmd)).toBe(true);
});

test("a server outside the folders the app may look into is found", async () => {
  const granted = new Set(nshConfig.capabilities.process.execute);
  // What made such a program seem to be missing
  await expect(fs.exists("/bin/ls")).rejects.toThrow();
  /** Programs cannot be started under test; this one prints what the shell would. */
  const shell = async (cmd: string, args?: string[] | null) => {
    if (!granted.has(cmd)) throw new Error("ERR_ACCESS_DENIED");
    return { code: 0, stdout: args?.includes("/bin/ls") ? "/bin/ls" : "", stderr: "" };
  };
  expect(await firstExecutable(["/nowhere/ls", "/bin/ls"], shell)).toBe("/bin/ls");
  expect(await firstExecutable(["/nowhere/ls"], shell)).toBe(null);
});
