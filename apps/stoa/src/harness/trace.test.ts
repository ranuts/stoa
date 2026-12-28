import { describe, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { removeTestDir } from "../test-fs";
import {
  appendTurnTrace,
  buildTurnTrace,
  computeCacheHitRatio,
  readTurnTraces,
  summarizeTurnTraces,
} from "./trace";

describe("Turn Trace telemetry & observability (src/harness/trace.ts)", () => {
  test("computeCacheHitRatio calculates KV prefix reuse ratio safely", () => {
    expect(computeCacheHitRatio(4, 6343)).toBe(0.999);
    expect(computeCacheHitRatio(500, 0)).toBe(0);
    expect(computeCacheHitRatio(undefined, undefined)).toBeUndefined();
  });

  test("buildTurnTrace masks secrets in errors and classifies tool outcomes", () => {
    const trace = buildTurnTrace({
      sessionId: "sess-1",
      turnId: "msg-2",
      route: "local",
      model: "qwen3.5-9b",
      routeKind: "chat",
      promptChars: 420,
      imageCount: 0,
      ragExcerptCount: 2,
      recalledMemoryCount: 1,
      steps: 2,
      toolCalls: [
        { id: "t1", name: "read_text_file", args: "{}", result: "file content" },
        { id: "t2", name: "run_shell_command", args: "{}", result: "Denied by user" },
      ],
      wallMs: 1450,
      metrics: { wallMs: 1450, promptMs: 480, promptN: 4, cacheN: 6343, predictedN: 120, predTps: 52.09 },
      finishReason: "repetition_loop",
      isRegenerate: true,
      error: "Bearer sk-1234567890abcdef1234567890abcdef failed",
    });

    expect(trace.cacheHitRatio).toBe(0.999);
    expect(trace.predTps).toBe(52.1);
    expect(trace.repetitionLoop).toBe(true);
    expect(trace.isRegenerate).toBe(true);
    expect(trace.toolCalls).toEqual([
      { name: "read_text_file", ok: true },
      { name: "run_shell_command", ok: false },
    ]);
    expect(trace.error).not.toContain("sk-1234567890abcdef");
  });

  test("appendTurnTrace, readTurnTraces, and summarizeTurnTraces round-trip cleanly", async () => {
    const baseDir = process.dataDir || os.homedir();
    const tmpDir = `${baseDir}/.stoa-trace-test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      const r1 = buildTurnTrace({
        sessionId: "s1",
        turnId: "m1",
        route: "local",
        model: "qwen3.5-9b",
        promptChars: 200,
        imageCount: 0,
        ragExcerptCount: 0,
        recalledMemoryCount: 0,
        steps: 1,
        toolCalls: [{ id: "1", name: "local_rag", args: "{}", result: "ok" }],
        wallMs: 1000,
        metrics: { wallMs: 1000, promptN: 10, cacheN: 990, predTps: 50 },
        finishReason: "stop",
      });
      const r2 = buildTurnTrace({
        sessionId: "s1",
        turnId: "m2",
        route: "cloud",
        model: "claude-sonnet",
        promptChars: 5000,
        imageCount: 0,
        ragExcerptCount: 1,
        recalledMemoryCount: 1,
        steps: 2,
        toolCalls: [{ id: "2", name: "edit_file", args: "{}", result: "Error: target mismatch" }],
        wallMs: 3000,
        finishReason: "repetition_loop",
        isRegenerate: true,
        error: "timeout",
      });

      expect(await appendTurnTrace(r1, tmpDir)).toBe(true);
      expect(await appendTurnTrace(r2, tmpDir)).toBe(true);

      const loaded = await readTurnTraces({ dataDir: tmpDir });
      expect(loaded.length).toBe(2);

      const summary = summarizeTurnTraces(loaded);
      expect(summary.totalTurns).toBe(2);
      expect(summary.localTurns).toBe(1);
      expect(summary.cloudTurns).toBe(1);
      expect(summary.errorTurns).toBe(1);
      expect(summary.repetitionLoops).toBe(1);
      expect(summary.regenerateRate).toBe(0.5);
      expect(summary.avgWallMs).toBe(2000);
      expect(summary.avgPredTps).toBe(50);
      expect(summary.avgCacheHitRatio).toBe(0.99);
      expect(summary.totalToolCalls).toBe(2);
      expect(summary.failedToolCalls).toBe(1);
      expect(summary.byModel["qwen3.5-9b"]?.turns).toBe(1);
      expect(summary.byModel["claude-sonnet"]?.errors).toBe(1);
    } finally {
      await removeTestDir(tmpDir);
    }
  });
});
