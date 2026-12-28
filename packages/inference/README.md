# `@stoa/inference`

Pure TypeScript local & cloud LLM inference control plane: model catalog, hardware RAM fit math, multi-backend driver routing (`llama.cpp`, Apple `MLX`, `fermion`), hardware-aware auto-tuner, heuristic prompt router, OpenAI/Anthropic streaming wire client, KV slot manager, and streaming repetition-loop circuit breaker.

## Responsibilities & Design Philosophy

- **Pick the model, not the engine**: callers select a model (`Qwen3.5-9B`, `Qwen3.5-35B-A3B · UD-IQ2`, `Neutrino-2`, `Gemma4-12B`, etc.) while `@stoa/inference` resolves the optimal backend driver, KV cache quantization tier, speculative decoding mode, and anti-repetition sampling defaults for the host's RAM and OS.
- **Strictly runtime-agnostic**: depends **only** on `@stoa/core` and standard Web `fetch`. Zero `nsh`, `process.spawn`, filesystem, or UI dependencies (OS process launching and `sysctl` probing stay in thin adapters inside `apps/stoa/src/inference/`).

## Module Map

| Module (`@stoa/inference/*`) | Role |
| --- | --- |
| `models` | Curated local model catalog (`MODELS`), quant tiers, vision projectors (`mmproj`), speculative draft repos (`draftHfRepo`), and backend preferences (`preferredBackend`, `fermionModelId`, `isUltraLowBit`) |
| `model-names` | Human-readable model display name normalizer (`friendlyModelName`) |
| `fit-math` | Pure memory math (`buildHardwareProfile`, `evaluateModelFit`, `wiredLimitCommand`) predicting `fits` / `tight` / `swap` across `16k`, `32k-q8`, `32k-q8q4`, and `64k-q4` |
| `backends` | Pluggable backend registry (`BACKEND_DRIVERS` for `llama.cpp`, `mlx`, `fermion`), OS fallback routing (`resolveEffectiveBackend`), and CLI arg builders (`buildMlxArgs`, `buildFermionArgs`) |
| `auto-tuner` | Hardware-aware tuning (`recommendLocalTuning`, `recommendSamplingProfile`, `isUltraLowBitQuant`): picks KV quant tier, enforces `>32K` draft step-down, enables `--cpu-moe` on tight RAM, and tightens anti-repetition penalties for `IQ1`/`IQ2`/sub-2-bit weights |
| `router` | Zero-latency heuristic router (`recommendRoute`) directing images to 4B vision, >14K prompts to cloud, concurrency/math prompts to 12B / Thinking ON, and everyday chat to 9B fast mode |
| `presets` | Sampling & graded `reasoningEffort` (`none`/`low`/`medium`/`high`) presets |
| `stream-guard` | Rolling n-gram streaming repetition-loop circuit breaker (`createRepetitionGuard`) that aborts 4x consecutive 24–160 char loops without false-tripping Markdown tables or code |
| `client` | Unified OpenAI + Anthropic Messages streaming SSE client (`streamChat`, `buildChatUrl`, `checkServerHealth`, `saveKvSlot`, `restoreKvSlot`) with automatic HTTP-400 optional-parameter downgrade and secret masking |
| `cloud-presets` | Built-in cloud provider definitions, base URL normalization, and provider detection |
| `kv-cache` | Serialized per-session LRU KV slot manager (`SessionKvSlotManager`, `slotFilenameForSession`) for fast `llama-server` slot save/restore |
| `hf-search` | Hugging Face GGUF repository search and multi-shard GGUF filename parsing |

## Quick Usage

```ts
import {
  buildHardwareProfile,
  createRepetitionGuard,
  MODELS,
  recommendLocalTuning,
  recommendRoute,
} from "@stoa/inference";

const hw = buildHardwareProfile(16, true);
const model = MODELS.find((m) => m.id === "qwen3.5-35b-ud-iq2")!;
const tuning = recommendLocalTuning(model, hw, { platform: "macos" });
// -> backend: "llama.cpp", cpuMoeOffload: true, sampling: { minP: 0.05, repeatPenalty: 1.08, presencePenalty: 0.25 }

const advice = recommendRoute("Fix this async race condition", false);
// -> kind: "hard", enableThinking: true

const guard = createRepetitionGuard();
```

## Architecture Boundary

Enforced mechanically by `scripts/verify-quality.ts` (Check #12):
- Depends **only** on `@stoa/core`.
- **Must NOT** import `nsh`, `nsh/*`, `process`, `apps/*`, or `src/*`.

## Testing

```bash
bun test packages/inference
# or run all pure workspace package tests:
bun run test:packages
```
