import { expect, test } from "nsh/test";
import { windowsCliCommand } from "./cli-backend";
import { mcpEnvironment } from "./mcp-stdio";
import {
  findJsRuntime,
  jsRuntimeCommand,
  onJsRuntimeMissing,
  spawnJsRuntime,
  type StoaPlatform,
  userProgramEnv,
  userProgramPath,
} from "./platform";
import {
  type CpuArch,
  type GpuBackend,
  installRuntimeDependencies,
  type InstallerIo,
  resolveDepInstallPlan,
  type RuntimeEnvironment,
} from "./runtime-installer";
import { shellCommandIn, wrapCommandWithOsSandbox } from "./harness/tools/os-sandbox";
import nshConfig from "../nsh.json";

const granted = new Set(nshConfig.capabilities.process.execute);
const SCRIPT = "console.log(1)";

test("every way to start Bun or Node uses a program the app may execute", () => {
  const cases: Array<[StoaPlatform, string]> = [
    ["macos", "bun"],
    ["macos", "/opt/homebrew/bin/node"],
    ["macos", "/home/u/.bun/bin/bun"],
    ["macos", "/home/u/.nvm/versions/node/v24.0.0/bin/node"],
    ["linux", "/data/runtime/bin/bun"],
    ["windows", "bun.exe"],
    ["windows", "node.exe"],
    ["windows", "C:\\Users\\u\\data/runtime/bin/bun.exe"],
  ];
  for (const [platform, bin] of cases) {
    expect(granted.has(jsRuntimeCommand(bin, SCRIPT, platform).cmd)).toBe(true);
  }
  expect(jsRuntimeCommand("/data/runtime/bin/bun", SCRIPT, "macos")).toEqual({
    cmd: "/usr/bin/env",
    args: ["/data/runtime/bin/bun", "-e", SCRIPT],
  });
  // Node needs to be told that the script is a module
  expect(jsRuntimeCommand("node", SCRIPT, "linux").args).toEqual(["--input-type=module", "-e", SCRIPT]);
  // Large scripts on Linux/macOS run from a .mjs file to avoid Linux MAX_ARG_STRLEN (E2BIG)
  expect(jsRuntimeCommand("bun", "/tmp/gw.mjs", "linux", true)).toEqual({ cmd: "bun", args: ["/tmp/gw.mjs"] });
  expect(jsRuntimeCommand("/data/runtime/bin/node", "/tmp/gw.mjs", "linux", true)).toEqual({
    cmd: "/usr/bin/env",
    args: ["/data/runtime/bin/node", "/tmp/gw.mjs"],
  });
  // On Windows the installed Bun runs a script file through PowerShell so paths with spaces work safely
  expect(jsRuntimeCommand("C:\\Users\\Jane Doe/runtime/bin/bun.exe", "C:\\Users\\Jane Doe\\a.mjs", "windows")).toEqual({
    cmd: "powershell.exe",
    args: ["-NoProfile", "-Command", "& 'C:\\Users\\Jane Doe\\runtime\\bin\\bun.exe' 'C:\\Users\\Jane Doe\\a.mjs'"],
  });
});

test("without Bun and Node the user reads the app's explanation", async () => {
  let offers = 0;
  onJsRuntimeMissing(() => {
    offers++;
    return "Needs Bun";
  });
  const nothing = () =>
    findJsRuntime({ platform: "macos", answers: async () => false, exists: async () => false });
  await expect(spawnJsRuntime(SCRIPT, nothing)).rejects.toThrow("Needs Bun");
  expect(offers).toBe(1);
});

test("a runtime of the computer comes before the one Stoa installed", async () => {
  const find = (platform: StoaPlatform, onPath: string[]) =>
    findJsRuntime({
      platform,
      answers: async (bin) => onPath.includes(bin),
      exists: async (path) => path.includes("/runtime/bin/bun"),
    });
  expect(await find("macos", ["node", "bun"])).toBe("bun");
  expect(await find("linux", ["/usr/bin/node"])).toBe("/usr/bin/node");
  expect(await find("linux", [])).toMatch(/\/runtime\/bin\/bun$/);
  expect(await find("windows", ["node.exe"])).toBe("node.exe");
  expect(await find("windows", [])).toMatch(/\/runtime\/bin\/bun\.exe$/);
});

test("Bun is pinned for every desktop target", () => {
  const seen = new Set<string>();
  for (const platform of ["macos", "linux", "windows"] as const) {
    for (const arch of ["arm64", "x64"] as const) {
      const plan = resolveDepInstallPlan("bun", { platform, arch, gpu: "cpu" });
      const [asset] = plan.downloads ?? [];
      expect(asset.url).toMatch(/^https:\/\/github\.com\/oven-sh\/bun\/releases\/download\/bun-v[\d.]+\/bun-.*\.zip$/);
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(asset.size).toBeGreaterThan(50_000_000);
      seen.add(asset.sha256);
    }
  }
  expect(seen.size).toBe(6);
});

function environment(platform: StoaPlatform, arch: CpuArch, gpu: GpuBackend): RuntimeEnvironment {
  return { platform, arch, gpu, runtimeBinDir: "/data/runtime/bin", modelsDir: "/data/models", label: "" };
}

/** Serves the right download; unpacking puts a `bun` in place, or fails when unzip is missing. */
function bunHost(env: RuntimeEnvironment, hasUnzip: boolean) {
  const [asset] = resolveDepInstallPlan("bun", env).downloads ?? [];
  const files = new Map<string, number>();
  const io: InstallerIo = {
    run: async (cmd, args) => {
      if (cmd === "curl") files.set(args[args.indexOf("-o") + 1], asset.size);
      if (cmd === "unzip") {
        if (!hasUnzip) throw new Error("ENOENT");
        files.set(`${args[args.indexOf("-d") + 1]}/bun`, 1);
      }
      if (cmd === "tar") return { code: 1, stdout: "", stderr: "not in gzip format" };
      return { code: 0, stdout: cmd === "sh" ? `${asset.sha256}  file` : "", stderr: "" };
    },
    mkdir: async () => undefined,
    size: async (path) => files.get(path) ?? null,
    readdir: async () => [],
    unlink: async (path) => void files.delete(path),
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? 0);
      files.delete(from);
    },
  };
  return { files, io };
}

test("Bun is unpacked next to the other installed programs", async () => {
  const env = environment("linux", "x64", "cpu");
  const host = bunHost(env, true);
  const res = await installRuntimeDependencies(["bun"], undefined, { env, io: host.io });
  expect(res).toEqual({ installed: ["bun"], failed: [] });
  expect([...host.files.keys()]).toEqual(["/data/runtime/bin/bun"]);
});

test("a computer without unzip is told what to install", async () => {
  const env = environment("linux", "x64", "cpu");
  const res = await installRuntimeDependencies(["bun"], undefined, { env, io: bunHost(env, false).io });
  expect(res.failed[0].error).toContain("Install unzip");
});

test("Windows starts the subscription programs by the names it may use", () => {
  expect(windowsCliCommand("claude", ["C:\\npm\\claude", "C:\\npm\\claude.cmd"])).toBe("claude.cmd");
  expect(windowsCliCommand("claude", ["C:\\Users\\u\\.local\\bin\\claude.exe"])).toBe("claude");
  expect(windowsCliCommand("codex", ["C:\\npm\\codex"])).toBe(null);
  for (const name of ["claude", "codex", "agy"]) {
    expect(granted.has(name) && granted.has(`${name}.cmd`)).toBe(true);
  }
});

test("Windows commands go to PowerShell, other systems to sh", async () => {
  const win = await wrapCommandWithOsSandbox("dir", "readonly", undefined, "windows");
  expect(win).toEqual({
    bin: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", "dir"],
    sandboxed: false,
    backend: "none",
  });
  expect(granted.has(win.bin)).toBe(true);
  expect((await wrapCommandWithOsSandbox("ls", "unrestricted", undefined, "linux")).bin).toBe("sh");
  expect(shellCommandIn("C:\\it's", "dir", "windows")).toBe(
    "Set-Location -LiteralPath 'C:\\it''s' -ErrorAction Stop; dir",
  );
  expect(shellCommandIn("/it's", "ls", "macos")).toBe("cd '/it'\\''s' && ls");
});


test("programs the user installed are told who the user is, so a CLI can read its login", async () => {
  expect(await userProgramEnv(async () => "jane", "macos")).toEqual([`PATH=${await userProgramPath()}`, "USER=jane"]);
  // Without a name the program still starts
  expect(await userProgramEnv(async () => "", "macos")).toEqual([`PATH=${await userProgramPath()}`]);
  expect(await userProgramEnv(async () => "jane", "windows")).toEqual([]);
});

test("an MCP server is told who the user is, unless the user set that for it", async () => {
  const programEnv = () => userProgramEnv(async () => "jane", "macos");
  const PATH = await userProgramPath();
  expect(await mcpEnvironment({ API_KEY: "a=b" }, programEnv)).toEqual({ PATH, USER: "jane", API_KEY: "a=b" });
  expect(await mcpEnvironment({ USER: "service", PATH: "/usr/bin" }, programEnv)).toEqual({
    PATH: "/usr/bin",
    USER: "service",
  });
});
