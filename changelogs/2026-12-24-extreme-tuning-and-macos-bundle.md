# 2026-12-24 · Complete Extreme Local-LLM Tuning Suite & Verify Standalone `Stoa.app`

## Background

Closed all remaining gaps between the industry local-LLM optimization study and Stoa's runtime: asymmetric KV cache quantization (`Q8/Q4`), 32 GB+ Sparse MoE catalog with `--cpu-moe` offloading, optional Draft-model speculative decoding (`draft-simple,ngram-simple`), one-click copyable macOS GPU wired-memory unlock hint, and live macOS `.app` bundle verification via `scripts/package-macos.sh`.

## File-Level Diff

- `src/fit.ts`: Upgraded context mode to 3-way `16k` / `32k-q8` (`+1.27 GB`) / `32k-q8q4` (`+0.95 GB`); added `wiredUnlockMb` and `wiredLimitCommand` (always reserving 3 GB for macOS).
- `src/models.ts`: Added `Gemma4-26B-A4B (Q4_K_M)` and `Qwen3.5-35B-A3B (Q4_K_M)` Sparse MoE entries plus `draftHfRepo` metadata.
- `src/engine.ts`: Extracted pure `buildEngineArgs` supporting `-ctk q8_0 -ctv q4_0`, `--cpu-moe`, and `--spec-type draft-simple,ngram-simple --spec-draft-hf ...`.
- `src/storage.ts`, `App.tsx`, `App.test.tsx`: Added `16K → 32K Q8 → 32K Q8/Q4` cycle, `Draft: ON/OFF`, `CPU MoE: Auto/ON`, one-click copyable macOS GPU unlock pill, and 6/6 passing tests.
- `README.md`, `changelogs/README.md`: Documented full extreme-tuning suite and logged verification.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 6/6 tests passed (40 ms).
- `bash scripts/package-macos.sh`: verified standalone macOS `Stoa.app` packaging with bundled `llama-server`.
