import { describe, expect, test } from "bun:test";
import {
  buildHardwareProfile,
  buildModelSpecFromHfFile,
  createRepetitionGuard,
  MODELS,
  recommendLocalTuning,
  recommendRoute,
  resolveEffectiveBackend,
} from "./index";

describe("@stoa/inference pure package (zero nsh runtime dependency)", () => {
  test("routes Neutrino-2 to fermion on macOS/Linux and falls back to llama.cpp on Windows", () => {
    const neutrino = MODELS.find((m) => m.id === "neutrino-2");
    expect(neutrino).toBeDefined();
    if (!neutrino) return;
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "macos")).toBe("fermion");
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "windows")).toBe("llama.cpp");
  });

  test("hardware auto-tuner steps down draft speculation above 32K and tightens low-bit penalties", () => {
    const gemma12b = MODELS.find((m) => m.id === "gemma4-12b");
    const iq2 = MODELS.find((m) => m.id === "qwen3.5-35b-ud-iq2");
    expect(gemma12b).toBeDefined();
    expect(iq2).toBeDefined();
    if (!gemma12b || !iq2) return;

    const hw32 = buildHardwareProfile(32, true);
    const tune64k = recommendLocalTuning(gemma12b, hw32, { platform: "macos", desiredContext: "64k-q4" });
    expect(tune64k.specMode).not.toBe("draft");

    const hw16 = buildHardwareProfile(16, true);
    const tuneIq2 = recommendLocalTuning(iq2, hw16, { platform: "macos" });
    expect(tuneIq2.cpuMoeOffload).toBe(true);
    expect(tuneIq2.sampling.repeatPenalty).toBeGreaterThanOrEqual(1.08);
    expect(tuneIq2.sampling.presencePenalty).toBeGreaterThanOrEqual(0.25);
  });

  test("recommendRoute and createRepetitionGuard work completely standalone under Bun", () => {
    expect(recommendRoute("Fix async race condition", false).kind).toBe("hard");
    expect(recommendRoute("Describe screenshot", true).kind).toBe("vision");
    const guard = createRepetitionGuard();
    const phrase = "Let us double-check the KV cache budget immediately. ";
    expect([1, 2, 3, 4].map(() => Boolean(guard.push(phrase)))).toEqual([false, false, false, true]);
  });

  test("buildModelSpecFromHfFile hashes long slugs deterministically without Node/nsh crypto globals", () => {
    const longFile = {
      repoId: "bartowski/Very-Long-Organization-Model-Name-Instruct-GGUF",
      fileName: "Very-Long-Organization-Model-Name-Instruct-Q4_K_M.gguf",
      quant: "Q4_K_M",
      sizeBytes: 4_500_000_000,
      sizeGb: 4.5,
    };
    const specA = buildModelSpecFromHfFile(longFile);
    const specB = buildModelSpecFromHfFile(longFile);
    expect(specA.id).toBe(specB.id);
    expect(specA.id.length).toBeLessThanOrEqual(44);
    expect(specA.id).toMatch(/-[0-9a-f]{8}$/);
  });
});
