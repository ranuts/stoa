import * as fs from "fs/promises";
import { expect, test } from "nsh/test";
import os from "os";
import process from "process";
import {
  assertPortFree,
  buildEngineArgs,
  buildResumableDownloadArgs,
  canAddVision,
  findLocalModel,
  pickModelFiles,
  waitForEngineReady,
} from "./inference/engine";
import { buildModelSpecFromHfFile, parseHfGgufTree, splitGgufParts, type HfGgufFile } from "./inference/hf-search";
import { evaluateModelFit } from "./inference/fit";
import { MODELS, type ModelSpec } from "./inference/models";
import {
  findWhisperModel,
  installRuntimeDependencies,
  resolveDepInstallPlan,
  toSpawnCommand,
  type CpuArch,
  type GpuBackend,
  type InstallerIo,
  type RuntimeEnvironment,
} from "./runtime-installer";
import type { StoaPlatform } from "./platform";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ServerStatus } from "./types";

function environment(platform: StoaPlatform, arch: CpuArch, gpu: GpuBackend): RuntimeEnvironment {
  return { platform, arch, gpu, runtimeBinDir: "/data/runtime/bin", modelsDir: "/data/models", label: "" };
}

/** A disk and command line in memory: curl writes `served(url)`, the hash command reports `digest`. */
function fakeHost(served: (url: string) => number, digest: (file: string) => string) {
  const files = new Map<string, number>();
  const commands: string[] = [];
  const io: InstallerIo = {
    run: async (cmd, args) => {
      commands.push(cmd);
      let stdout = "";
      if (cmd === "curl") files.set(args[args.indexOf("-o") + 1], served(args[args.length - 1]));
      if (cmd === "sh") stdout = `${digest(args[args.length - 1])}  file\n`;
      if (cmd === "tar") files.set(`${args[3]}/llama-server`, 1);
      return { code: 0, stdout, stderr: "" };
    },
    mkdir: async () => undefined,
    size: async (path) => files.get(path) ?? null,
    readdir: async (dir) =>
      Array.from(files.keys()).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
    unlink: async (path) => {
      files.delete(path);
    },
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? 0);
      files.delete(from);
    },
  };
  return { files, commands, io };
}

test("every desktop target has pinned, checksummed llama-server archives", () => {
  const targets: Array<[StoaPlatform, CpuArch, GpuBackend, RegExp]> = [
    ["macos", "arm64", "metal", /bin-macos-arm64\.tar\.gz$/],
    ["macos", "x64", "cpu", /bin-macos-x64\.tar\.gz$/],
    ["linux", "x64", "cpu", /bin-ubuntu-x64\.tar\.gz$/],
    ["linux", "x64", "vulkan", /bin-ubuntu-vulkan-x64\.tar\.gz$/],
    ["linux", "x64", "cuda", /bin-ubuntu-cuda-12\.8-x64\.tar\.gz$/],
    ["linux", "arm64", "cpu", /bin-ubuntu-arm64\.tar\.gz$/],
    ["windows", "x64", "vulkan", /bin-win-vulkan-x64\.zip$/],
    ["windows", "x64", "cuda", /bin-win-cuda-12\.4-x64\.zip$/],
    ["windows", "arm64", "cpu", /bin-win-cpu-arm64\.zip$/],
  ];
  for (const [platform, arch, gpu, name] of targets) {
    const plan = resolveDepInstallPlan("llama-server", { platform, arch, gpu });
    expect(plan.strategy).toBe("github-release");
    expect(plan.downloads?.[0].name ?? "").toMatch(name);
    for (const d of plan.downloads ?? []) {
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(d.url).toMatch(/\/releases\/download\/b\d+\//);
    }
    // The CUDA builds do not start on the GPU without their runtime libraries.
    expect(plan.downloads?.length).toBe(gpu === "cuda" ? 2 : 1);
  }
});

test("an unsupported target fails with the reason and downloads nothing", async () => {
  const host = fakeHost(() => 0, () => "");
  const res = await installRuntimeDependencies(["llama-server"], undefined, {
    env: environment("android", "arm64", "cpu"),
    io: host.io,
  });
  expect(res.failed[0].error).toContain("no prebuilt llama-server for android arm64");
  expect(host.commands).toEqual([]);
});

test("an archive with a wrong checksum is deleted and never unpacked", async () => {
  const env = environment("macos", "arm64", "metal");
  const [asset] = resolveDepInstallPlan("llama-server", env).downloads ?? [];
  const host = fakeHost(() => asset.size, () => "0".repeat(64));
  const res = await installRuntimeDependencies(["llama-server"], undefined, { env, io: host.io });
  expect(res.installed).toEqual([]);
  expect(res.failed[0].error).toContain("failed its checksum");
  expect(host.files.size).toBe(0);
  expect(host.commands).toEqual(["curl", "sh"]);
});

test("a verified archive is unpacked after its checksum and cleaned up", async () => {
  const env = environment("macos", "arm64", "metal");
  const [asset] = resolveDepInstallPlan("llama-server", env).downloads ?? [];
  const host = fakeHost(() => asset.size, () => asset.sha256);
  const res = await installRuntimeDependencies(["llama-server"], undefined, { env, io: host.io });
  expect(res.installed).toEqual(["llama-server"]);
  expect(host.commands).toEqual(["curl", "sh", "tar", "/usr/bin/xattr", "/bin/chmod"]);
  expect(Array.from(host.files.keys())).toEqual(["/data/runtime/bin/llama-server"]);
});

test("the whisper model only gets its final name when complete, and a truncated one is not installed", async () => {
  const env = environment("macos", "arm64", "metal");
  const [model] = resolveDepInstallPlan("whisper-model", env).downloads ?? [];
  const cut = fakeHost(() => 1000, () => model.sha256);
  const failed = await installRuntimeDependencies(["whisper-model"], undefined, { env, io: cut.io });
  expect(failed.failed[0].error).toContain("1000 bytes instead of");
  expect(await findWhisperModel(["/data/models"], cut.io)).toBe(null);

  cut.files.set("/data/models/ggml-base.bin", 1000);
  expect(await findWhisperModel(["/data/models"], cut.io)).toBe(null);

  const good = fakeHost(() => model.size, () => model.sha256);
  await installRuntimeDependencies(["whisper-model"], undefined, { env, io: good.io });
  expect(await findWhisperModel(["/data/models"], good.io)).toBe("/data/models/ggml-base.bin");
});

test("downloaded binaries start through a launcher the app may execute", () => {
  const bin = "/data/runtime/bin/llama-server";
  expect(toSpawnCommand(bin, ["--port", "1"], "/data/runtime/bin", "macos")).toEqual({
    cmd: "/usr/bin/env",
    args: [bin, "--port", "1"],
  });
  expect(toSpawnCommand("llama-server", ["-h"], "/data/runtime/bin", "macos")).toEqual({
    cmd: "llama-server",
    args: ["-h"],
  });
});

test("quants of one repository with a long name get different, stable model ids", () => {
  const file = (quant: string): HfGgufFile => ({
    repoId: "some-organization/A-Very-Long-Model-Name-27B-Instruct-GGUF",
    fileName: `A-Very-Long-Model-Name-27B-Instruct-${quant}.gguf`,
    quant,
    sizeBytes: 1,
    sizeGb: 1,
  });
  const q4 = buildModelSpecFromHfFile(file("Q4_K_M")).id;
  const q8 = buildModelSpecFromHfFile(file("Q8_0")).id;
  expect(q4 === q8).toBe(false);
  expect(q4.length).toBeLessThan(45);
  expect(buildModelSpecFromHfFile(file("Q4_K_M")).id).toBe(q4);
});

test("a split GGUF is one entry, downloads every part and loads only when complete", () => {
  const part = (n: number) => `Q4_K_M/Big-70B-Q4_K_M-0000${n}-of-00003.gguf`;
  const files = parseHfGgufTree("org/Big-70B-GGUF", [1, 2, 3].map((n) => ({ path: part(n), size: 10e9 })));
  expect(files.length).toBe(1);
  expect(files[0].sizeBytes).toBe(30e9);

  const spec = buildModelSpecFromHfFile(files[0]);
  expect(splitGgufParts(spec.hfFileHint)).toEqual([part(1), part(2), part(3)]);
  expect(buildResumableDownloadArgs(spec, "/tmp/x", part(2)).url).toContain("/resolve/main/" + part(2));

  const local = [1, 2, 3].map((n) => part(n).split("/")[1]);
  expect(pickModelFiles(local.slice(0, 2), spec)).toBe(null);
  expect(pickModelFiles(local, spec)?.model).toBe(local[0]);
});

test("a shared folder never lends another model's vision projector", () => {
  const model = MODELS.find((m) => m.id === "gemma4-e4b") as ModelSpec;
  const own = "mmproj-gemma-4-E4B-it-F16.gguf";
  const other = "mmproj-Qwen3-VL-8B-F16.gguf";
  expect(pickModelFiles([model.hfFileHint, other, "mmproj-F16.gguf"], model)?.mmproj).toBe(undefined);
  expect(pickModelFiles([other, own, model.hfFileHint], model)?.mmproj).toBe(own);
  expect(pickModelFiles([model.hfFileHint, "mmproj-F16.gguf"], model, true)?.mmproj).toBe("mmproj-F16.gguf");
});

const modelOf = (id: string) => MODELS.find((m) => m.id === id) as ModelSpec;

test("a model downloaded under the name of an earlier version is still found", () => {
  const earlier = {
    "gemma4-e4b": "gemma-4-E4B-it-Q6_K.gguf",
    "ministral-3-14b": "Ministral-3-14B-Instruct-Q4_K_M.gguf",
    "devstral-small-24b": "Devstral-Small-24B-Instruct-Q4_K_M.gguf",
    "gemma4-26b-moe": "gemma-4-26B-A4B-it-Q4_K_M.gguf",
  };
  for (const [id, file] of Object.entries(earlier)) {
    const model = modelOf(id);
    expect(pickModelFiles([file], model)?.model).toBe(file);
    expect(pickModelFiles([file, model.hfFileHint], model)?.model).toBe(model.hfFileHint);
  }
});

test("a computer with 8 GB has a model that fits, with files of its own", () => {
  const model = modelOf("gemma4-e2b");
  const budget = Math.round(8 * 0.68 * 10) / 10;
  expect(evaluateModelFit(model.rssGb, "32k-q8q4", budget).status).toBe("fits");
  expect(evaluateModelFit(model.rssGb, "32k-q8", budget).status).not.toBe("swap");
  // The larger Gemma speeds itself up with another file of the same name
  expect(pickModelFiles(["gemma-4-E2B-it-Q4_K_M.gguf"], model)).toBe(null);
  expect(pickModelFiles([model.hfFileHint], modelOf("gemma4-e4b"))).toBe(null);
  expect(pickModelFiles([model.hfFileHint, "gemma-4-E4B-it-mmproj-BF16.gguf"], model)?.mmproj).toBe(undefined);
});

test("the first Devstral is not given the vision file of the second", () => {
  const model = modelOf("devstral-small-24b");
  const vision = "Devstral-Small-2-24B-Instruct-2512-mmproj-BF16.gguf";
  const earlier = "Devstral-Small-24B-Instruct-Q4_K_M.gguf";
  expect(pickModelFiles([model.hfFileHint, vision], model)?.mmproj).toBe(vision);
  expect(pickModelFiles([earlier, vision], model)?.mmproj).toBe(undefined);
  expect(canAddVision(model, { modelPath: `/m/${earlier}` })).toBe(false);
  expect(canAddVision(model, { modelPath: `/m/${model.hfFileHint}` })).toBe(true);
  expect(canAddVision(model, { modelPath: `/m/${model.hfFileHint}`, mmprojPath: `/m/${vision}` })).toBe(false);
});

test("a model without a vision file starts without one, and with its own once that is there", async () => {
  const dataDir = process.dataDir;
  const root = `${dataDir || os.homedir()}/stoa-vision-test-${Math.random().toString(36).slice(2)}`;
  setDataDir(root);
  try {
    await fs.mkdir(`${root}/models`, { recursive: true });
    const model = modelOf("ministral-3-14b");
    const put = (name: string) => fs.writeFile(`${root}/models/${name}`, "x");
    await put(model.hfFileHint);
    await put("Devstral-Small-2-24B-Instruct-2512-mmproj-BF16.gguf");
    const start = { model, port: 8080, contextMode: "16k", specMode: "ngram", cpuMoeOffload: false } as const;
    expect(buildEngineArgs(start, await findLocalModel(model, []))).not.toContain("--mmproj");
    await put("Ministral-3-14B-Instruct-2512-mmproj-BF16.gguf");
    const args = buildEngineArgs(start, await findLocalModel(model, []));
    expect(args[args.indexOf("--mmproj") + 1]).toBe(`${root}/models/Ministral-3-14B-Instruct-2512-mmproj-BF16.gguf`);
  } finally {
    setDataDir(dataDir);
    await removeTestDir(root);
  }
});

const online = (modelName: string): ServerStatus => ({ state: "online", modelName, detail: "Ready" });
const offline: ServerStatus = { state: "offline", modelName: "Offline", detail: "Connection refused" };

test("a port held by another server is reported instead of being taken for Ready", async () => {
  const noWait = async () => undefined;
  await expect(assertPortFree(8080, async () => online("old-model"), noWait)).rejects.toThrow(
    /Port 8080 is already used.*old-model/,
  );
  let calls = 0;
  await assertPortFree(8080, async () => (++calls < 3 ? online("stopping") : offline), noWait);
  expect(calls).toBe(3);

  const args = buildEngineArgs(
    { model: MODELS[0], port: 8080, contextMode: "16k", specMode: "ngram", cpuMoeOffload: false },
    null,
  );
  expect(args[args.indexOf("--alias") + 1]).toBe(MODELS[0].id);
  await expect(
    waitForEngineReady({
      expectedModel: "new-model",
      isAlive: () => true,
      probe: async () => online("old-model"),
      downloadedBytes: async () => 0,
    }),
  ).rejects.toThrow(/runs old-model, not new-model/);
});

test("the start timeout waits for a growing download and ends a stalled one", async () => {
  let time = 0;
  const start = (bytesAt: (t: number) => number, readyAt: number) =>
    waitForEngineReady({
      expectedModel: "m",
      isAlive: () => true,
      probe: async () => (time >= readyAt ? online("m") : offline),
      downloadedBytes: async () => bytesAt(time),
      timeoutMs: 10_000,
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
    });
  await start((t) => t, 60_000);
  expect(time).toBe(60_000);
  time = 0;
  await expect(start((t) => Math.min(t, 5_000), 60_000)).rejects.toThrow(/Timed out/);
  expect(time).toBe(15_000);
});
