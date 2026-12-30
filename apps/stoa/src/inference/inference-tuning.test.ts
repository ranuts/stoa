import { describe, expect, test } from "nsh/test";
import { recommendLocalTuning, recommendSamplingProfile } from "./auto-tuner";
import { buildFermionArgs, resolveEffectiveBackend } from "./backends";
import { buildEngineArgs } from "./engine";
import { buildHardwareProfile } from "./fit";
import { MODELS } from "./models";
import { createRepetitionGuard } from "@stoa/inference/stream-guard";

describe("Unified local inference backends, auto-tuner & repetition guard", () => {
  test("resolveEffectiveBackend routes fermion-native models automatically and falls back safely on Windows", () => {
    const neutrino = MODELS.find((m) => m.id === "neutrino-2")!;
    const qwen9b = MODELS.find((m) => m.id === "qwen3.5-9b")!;
    expect(neutrino).toBeDefined();
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "macos")).toBe("fermion");
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "linux")).toBe("fermion");
    expect(resolveEffectiveBackend(neutrino, "llama.cpp", "windows")).toBe("llama.cpp");
    expect(resolveEffectiveBackend(qwen9b, "mlx", "macos")).toBe("mlx");
    expect(resolveEffectiveBackend(qwen9b, "mlx", "windows")).toBe("llama.cpp");
  });

  test("buildFermionArgs selects --kv compact on tight/64k contexts and --kv auto otherwise", () => {
    const neutrino = MODELS.find((m) => m.id === "neutrino-2")!;
    expect(buildFermionArgs(neutrino, 8000, "32k-q8", false)).toEqual([
      "serve",
      "neutrino-2",
      "--host",
      "127.0.0.1",
      "--port",
      "8000",
      "--kv",
      "auto",
    ]);
    expect(buildFermionArgs(neutrino, 8000, "64k-q4", false)).toContain("compact");
    expect(buildFermionArgs(neutrino, 8000, "32k-q8q4", false)).toContain("compact");
  });

  test("recommendLocalTuning adapts KV cache, speculation, MoE offload, and low-bit sampling by RAM", () => {
    const hw16 = buildHardwareProfile(16, true);
    const hw64 = buildHardwareProfile(64, true);
    const udIq2 = MODELS.find((m) => m.id === "qwen3.5-35b-ud-iq2")!;
    const gemma12b = MODELS.find((m) => m.id === "gemma4-12b")!;

    // 16 GB laptop running 10.8 GB UD-IQ2 MoE: avoids 32k-q8, enables CPU MoE offload & firmer anti-repetition
    const tuned16 = recommendLocalTuning(udIq2, hw16, { platform: "macos" });
    expect(tuned16.contextMode).not.toBe("32k-q8");
    expect(tuned16.cpuMoeOffload).toBe(true);
    expect(tuned16.sampling.repeatPenalty).toBeGreaterThanOrEqual(1.08);
    expect(tuned16.sampling.presencePenalty).toBeGreaterThanOrEqual(0.2);

    // 64 GB desktop running Gemma4-12B: fits 32k-q8 + draft speculation cleanly
    const tuned64 = recommendLocalTuning(gemma12b, hw64, { platform: "macos" });
    expect(tuned64.contextMode).toBe("32k-q8");
    expect(tuned64.specMode).toBe("draft");

    // Context > 32K (64k-q4): draft speculation automatically steps down to ngram-only
    const tuned64k = recommendLocalTuning(gemma12b, hw64, {
      platform: "macos",
      desiredContext: "64k-q4",
    });
    expect(tuned64k.specMode).toBe("ngram");
    const args64k = buildEngineArgs(
      {
        model: gemma12b,
        port: 8080,
        contextMode: "64k-q4",
        specMode: "draft",
        cpuMoeOffload: false,
      },
      null,
    );
    expect(args64k).toContain("ngram-simple");
    expect(args64k).not.toContain("draft-simple,ngram-simple");

    expect(recommendSamplingProfile(udIq2).presencePenalty).toBeGreaterThan(
      recommendSamplingProfile(gemma12b).presencePenalty,
    );
  });

  test("createRepetitionGuard trips on sustained loops while ignoring Markdown tables and normal prose", () => {
    const normalGuard = createRepetitionGuard();
    const markdownTable =
      "| Column A | Column B | Column C |\n" +
      "| -------- | -------- | -------- |\n" +
      "| 100.0 ms | 42.1 tok | fits RAM |\n" +
      "| 120.0 ms | 38.4 tok | tight    |\n" +
      "------------------------------------------------------------\n";
    expect(normalGuard.push(markdownTable)).toBeNull();
    expect(normalGuard.isTripped).toBe(false);

    const loopGuard = createRepetitionGuard();
    const phrase = "Therefore, we must verify the cache key again before retrying. ";
    expect(loopGuard.push("Initial reasoning summary.\n")).toBeNull();
    expect(loopGuard.push(phrase)).toBeNull();
    expect(loopGuard.push(phrase)).toBeNull();
    expect(loopGuard.push(phrase)).toBeNull();
    const trip = loopGuard.push(phrase);
    expect(trip).not.toBeNull();
    expect(trip?.tripped).toBe(true);
    expect(loopGuard.isTripped).toBe(true);
  });
});
