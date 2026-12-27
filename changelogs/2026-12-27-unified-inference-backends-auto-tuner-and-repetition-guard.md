# 2026-12-27 — Unified Local Inference Drivers (`llama`/`mlx`/`fermion`), Hardware Auto-Tuner & Anti-Repetition Guard

## Highlights

- **Pluggable Backend Driver Abstraction (`src/inference/backends.ts`, `src/inference/engine.ts`, `src/types.ts`, `nsh.json`)**:
  - Extended `EngineBackend` to `"llama.cpp" | "mlx" | "fermion"` with a unified `BACKEND_DRIVERS` registry and `resolveEffectiveBackend()` ("pick the model, not the engine" — automatically routing `neutrino-2` to `fermion serve` with `--kv auto`/`--kv compact` while falling back safely on unsupported OSes).
  - Added `fermion` executable entries to `nsh.json` capabilities (delivered automatically via `.nshpkg` OTA).
- **Pareto-Frontier Model Catalog & Speculative Decoding (`src/inference/models.ts`, `src/inference/engine.ts`)**:
  - Added `Qwen3.5-35B-A3B · UD-IQ2` (`10.8 GB`, Unsloth Dynamic ultra-low-bit MoE for 16 GB machines on `llama.cpp`) and `Neutrino-2` (`4.8 GB`, sub-2-bit Looped MoE on `fermion`).
  - Added `draftHfRepo` pairings for `Gemma4-12B`, `Gemma4-26B-A4B`, and `Qwen3.5-35B-A3B`, and automatically step down speculative draft decoding to `ngram-simple` when context exceeds 32K (`64k-q4`).
- **Hardware-Aware Auto-Tuner (`src/inference/auto-tuner.ts`)**:
  - Added `recommendLocalTuning()` selecting optimal backend, KV cache mode (`16k` / `32k-q8q4` / `32k-q8`), speculation mode, CPU MoE offload, eco mode, and low-bit anti-repetition sampling profile from actual machine RAM.
- **Cross-Engine Anti-Repetition Guard & Graded `reasoning_effort` (`src/inference/stream-guard.ts`, `src/inference/presets.ts`, `src/inference/client.ts`)**:
  - Added `createRepetitionGuard()` rolling n-gram loop circuit-breaker enabled by default on local SSE streams (stops 4× consecutive 24–160 char loops cleanly without false-tripping Markdown tables/code).
  - Added `reasoningEffort` (`none` | `low` | `medium` | `high`), `minP`, `repeatPenalty`, and `presencePenalty` support with automatic HTTP-400 `declinedParams` fallback.
- **Local Benchmark Harness (`scripts/bench-local.ts`, `bun run bench:local`) & Tests (`src/inference/inference-tuning.test.ts`)**:
  - Added a zero-dependency benchmark script testing short Chinese/coding TTFT & tok/s, strict JSON tool schema adherence, and long-context recall + loop survival against any local OpenAI endpoint.

## Verification

- `bun scripts/verify-quality.ts`: passed (11/11, including inference layer boundary check)
- `bun run test:e2e`: passed
- `nsh check`: 0 errors
- `nsh test`: 389/389 passed
