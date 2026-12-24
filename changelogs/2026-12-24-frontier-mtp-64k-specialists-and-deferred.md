# 2026-12-24 · Frontier Optimizations (MTP, 64K Q4, Specialist Models) & Explicitly Deferred Items

## Shipped in This Change

- **Native MTP Speculative Mode (`src/engine.ts`, `App.tsx`)**: Upgraded speculative toggle to a 3-way cycle (`Spec: N-gram` -> `Spec: Draft` -> `Spec: MTP`), passing `--spec-type draft-mtp,ngram-simple` so checkpoints trained with native Multi-Token Prediction heads get 2x–3x universal lossless speedups with 0 MB extra draft RAM.
- **`64K Q4` Extreme Context Mode (`src/fit.ts`, `src/engine.ts`)**: Added a 4th context step (`16K` -> `32K Q8` -> `32K Q8/Q4` -> `64K Q4`, passing `-c 65536 -ctk q4_0 -ctv q4_0`, `+1.45 GB` Fit Guard delta, 75% KV savings vs FP16).
- **Specialist Coding/Agent Catalog (`src/models.ts`)**: Added `Ministral-3-14B (Q4_K_M)` (~8.9 GB, 16 GB coding/reasoning specialist) and `Devstral-24B (Q4_K_M)` (~14.3 GB, 32 GB SWE Coding Agent specialist).

## Explicitly Deferred Frontier Items (Why Not Now & Exact Adoption Triggers)

### 1. TurboQuant (2–3 bit Rotated / Calibrated Eigenbasis KV Cache)
- **Why not implemented now**: TurboQuant KV quantization is currently in experimental `llama.cpp` community PRs/forks and is not yet merged into the stable Homebrew `llama.cpp` release (`v1.2.0` caps stable KV cache types at `q4_0`). Shipping fork-only CLI flags would break out-of-the-box startup for users on standard `llama-server`.
- **Exact trigger to implement**: Once stable `llama.cpp` exposes `tq2_0` / `tq3_0` (or equivalent rotated ultra-low-bit KV types) in `llama-server --help` under `-ctk` / `-ctv`, add a `"128k-tq"` step to `ContextMode` in `src/fit.ts` and `buildEngineArgs` in `src/engine.ts`.

### 2. GPU + Apple Neural Engine (ANE / NPU) Heterogeneous Offloading
- **Why not implemented now**: Scheduling dynamic-shape LLM Prefill or attention/FFN subgraphs across GPU Metal and Apple ANE / CoreML requires low-level C++/Metal/CoreML runtime kernels; Apple's ANE still imposes strict static-shape constraints that cannot be bypassed from an application-layer TSX client.
- **Exact trigger to implement**: Once upstream `Apple MLX` or `llama.cpp` ships a stable CLI flag for ANE/NPU hybrid offload (e.g. `--ane` or automatic Metal+ANE scheduling), expose a single toggle in `src/engine.ts` without custom kernel maintenance.

### 3. Native 1.58-bit Ternary Models (`BitNet b1.58` / `T-MAC` LUT Kernels)
- **Why not implemented now**: Post-hoc 1.58-bit compression degrades code and JSON tool-calling quality, and native ternary checkpoints require dedicated lookup-table runtimes (`bitnet.cpp` / patched forks) not yet unified into stock `llama-server`.
- **Exact trigger to implement**: Once frontier 9B–14B coding/agent checkpoints ship natively trained 1.58-bit weights supported by stock `llama-server`, add them directly to `src/models.ts` with updated `rssGb` footprints.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 8/8 tests passed (including `64K Q4` and `draft-mtp` CLI arg tests and UI cycle tests).
- `nsh build && nsh package --target macos`: verified updated standalone `Stoa.app`.
