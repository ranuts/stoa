import type { EngineBackend } from "@stoa/core/types";
import type { ContextMode } from "./fit-math";
import type { ModelSpec } from "./models";

export type DesktopPlatform = "macos" | "windows" | "linux";

export interface LocalBackendCapabilities {
  readonly supportsKvSlots: boolean;
  readonly supportsSpeculativeDecoding: boolean;
  readonly supportsMtp: boolean;
  readonly supportsCpuMoeOffload: boolean;
  readonly supportsLocalGguf: boolean;
}

export interface InferenceBackendDriver {
  readonly id: EngineBackend;
  readonly label: string;
  readonly defaultPort: number;
  readonly supportedPlatforms: readonly DesktopPlatform[];
  /** Whether this driver exposes `/v1/models` with Stoa's `--alias` model id. */
  readonly reportsAliasModelId: boolean;
  readonly capabilities: LocalBackendCapabilities;
}

export const BACKEND_DRIVERS: Readonly<Record<EngineBackend, InferenceBackendDriver>> = {
  "llama.cpp": {
    id: "llama.cpp",
    label: "llama.cpp (GGUF)",
    defaultPort: 8080,
    supportedPlatforms: ["macos", "windows", "linux"],
    reportsAliasModelId: true,
    capabilities: {
      supportsKvSlots: true,
      supportsSpeculativeDecoding: true,
      supportsMtp: true,
      supportsCpuMoeOffload: true,
      supportsLocalGguf: true,
    },
  },
  mlx: {
    id: "mlx",
    label: "Apple MLX",
    defaultPort: 8080,
    supportedPlatforms: ["macos"],
    reportsAliasModelId: false,
    capabilities: {
      supportsKvSlots: false,
      supportsSpeculativeDecoding: false,
      supportsMtp: false,
      supportsCpuMoeOffload: false,
      supportsLocalGguf: false,
    },
  },
  fermion: {
    id: "fermion",
    label: "Fermion (Sub-2-bit)",
    defaultPort: 8000,
    supportedPlatforms: ["macos", "linux"],
    reportsAliasModelId: false,
    capabilities: {
      supportsKvSlots: false,
      supportsSpeculativeDecoding: false,
      supportsMtp: false,
      supportsCpuMoeOffload: false,
      supportsLocalGguf: false,
    },
  },
};

/**
 * Resolves the effective backend driver for a model ("pick the model, not the engine").
 * Models that declare a `preferredBackend` (such as Neutrino-2 on `fermion`) automatically
 * route to that driver when supported on the current OS; unsupported OS/driver combinations
 * fall back safely to `llama.cpp`.
 */
export function resolveEffectiveBackend(
  model: Pick<ModelSpec, "preferredBackend">,
  requested: EngineBackend,
  platform: DesktopPlatform | "ios" | "android" | "web",
): EngineBackend {
  const candidate = model.preferredBackend ?? requested;
  if (platform === "ios" || platform === "android" || platform === "web") {
    return "llama.cpp";
  }
  const driver = BACKEND_DRIVERS[candidate];
  if (driver && driver.supportedPlatforms.includes(platform)) {
    return candidate;
  }
  return "llama.cpp";
}

export interface LlamaLaunchArgsOptions {
  model: Pick<ModelSpec, "id" | "hfRepo" | "quant" | "isMoe" | "draftHfRepo">;
  port: number;
  contextMode: ContextMode;
  specMode: "ngram" | "draft" | "mtp";
  cpuMoeOffload: boolean;
  ecoMode?: boolean;
  slotSavePath?: string;
}

export interface LocalGgufPaths {
  modelPath: string;
  mmprojPath?: string;
}

/**
 * Builds `llama-server` CLI arguments from model spec, local GGUF paths, KV tier,
 * speculative decoding mode, and MoE offload flags.
 */
export function buildLlamaArgs(
  opts: LlamaLaunchArgsOptions,
  local: LocalGgufPaths | null,
): string[] {
  const args: string[] = [];

  if (local) {
    args.push("-m", local.modelPath);
    if (local.mmprojPath) {
      args.push("--mmproj", local.mmprojPath);
    }
  } else {
    args.push("-hf", `${opts.model.hfRepo}:${opts.model.quant}`);
  }

  args.push(
    // Reported by /v1/models, so a launch can tell its own server from another one.
    "--alias",
    opts.model.id,
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--jinja",
    "-fa",
    "on",
    "-ngl",
    "99",
  );

  if (opts.slotSavePath) {
    args.push("--slot-save-path", opts.slotSavePath);
  }

  if (opts.contextMode === "32k-q8") {
    args.push("-c", "32768", "-ctk", "q8_0", "-ctv", "q8_0");
  } else if (opts.contextMode === "32k-q8q4") {
    args.push("-c", "32768", "-ctk", "q8_0", "-ctv", "q4_0");
  } else if (opts.contextMode === "64k-q4") {
    args.push("-c", "65536", "-ctk", "q4_0", "-ctv", "q4_0");
  } else {
    args.push("-c", "16384");
  }

  if (opts.ecoMode) {
    args.push("-b", "512", "-ub", "256");
  }

  if (opts.model.isMoe && opts.cpuMoeOffload) {
    args.push("--cpu-moe");
  }

  if (opts.specMode === "mtp") {
    args.push(
      "--spec-type",
      "draft-mtp,ngram-simple",
      "--spec-ngram-simple-size-n",
      "6",
      "--spec-ngram-simple-size-m",
      "32",
    );
  } else if (opts.specMode === "draft" && opts.model.draftHfRepo && opts.contextMode !== "64k-q4") {
    args.push(
      "--spec-type",
      "draft-simple,ngram-simple",
      "--spec-draft-hf",
      opts.model.draftHfRepo,
      "--spec-ngram-simple-size-n",
      "6",
      "--spec-ngram-simple-size-m",
      "32",
    );
  } else {
    args.push(
      "--spec-type",
      "ngram-simple",
      "--spec-ngram-simple-size-n",
      "6",
      "--spec-ngram-simple-size-m",
      "32",
    );
  }

  return args;
}

export function buildMlxArgs(model: Pick<ModelSpec, "hfRepo">, port: number): string[] {
  return ["--model", model.hfRepo, "--host", "127.0.0.1", "--port", String(port)];
}

/**
 * Builds `fermion serve <model>` CLI arguments with memory-aware Fermion-KV compression.
 * Uses `--kv compact` (4-bit KV) on 64K context or low-RAM setups, and `--kv auto` otherwise.
 */
export function buildFermionArgs(
  model: Pick<ModelSpec, "id" | "fermionModelId">,
  port: number,
  contextMode: ContextMode,
  compactKv = false,
): string[] {
  const slug = model.fermionModelId?.trim() || model.id;
  const kvMode = compactKv || contextMode === "64k-q4" || contextMode === "32k-q8q4" ? "compact" : "auto";
  return ["serve", slug, "--host", "127.0.0.1", "--port", String(port), "--kv", kvMode];
}
