# 2026-12-28 — Wave 2: Declarative Inference Drivers, GGUF Header Reader, Agy CLI, Web Sharing, & Remote Screen Fixes

## Highlights

- **Monorepo Workspace Sharing (`package.json`)**:
  - Added `apps/gateway`, `apps/relay`, and `apps/site` to root Bun `workspaces`, enabling all apps to directly consume `@stoa/core/*` and `@stoa/inference/*` without code duplication.
- **Declarative Provider Capabilities & Zero Vendor Sniffing (`packages/core`, `packages/inference`)**:
  - Added `ProviderCapabilities`, `ModelCapabilities`, `ProviderProtocol`, and `StructuredFinishReason` to `@stoa/core/types`.
  - Replaced hardcoded hostname sniffing (`anthropic.com`, `deepseek.com`, `openrouter.ai`) across `cloud-presets.ts`, `client.ts`, and `provider-pool.ts` with declarative `ProviderCapabilities`, explicit `protocol` overrides, `extraHeaders`, DeepSeek cutoff classification (`insufficient_system_resource`, `aborted`), structured repetition-loop stop reasons, and injectable `DeclinedParamStore`.
- **Pure Binary GGUF v2/v3 Header Reader & Capability-Scored Router**:
  - Added `@stoa/inference/gguf-header` (`parseGgufHeader` + `estimateKvCacheGbFromGguf`) and 64 KB `readGgufHeaderFromFile` in `apps/stoa/src/inference/engine.ts` to compute exact KV cache memory, MoE offload, and low-bit BPW penalties from real `.gguf` headers.
  - Elevated `BACKEND_DRIVERS` with capability flags + unified `buildLlamaArgs`; upgraded `recommendRoute` to score local models by modality/context/RAM and respect `hasReadyCloud`.
- **Pluggable `CliAgentDriver` Registry + Native `agy` (Antigravity CLI) Support**:
  - Refactored `apps/stoa/src/cli-backend.ts` into an extensible `CliAgentDriver` registry (`claude`, `codex`, `gemini`, `agy`) and wired live CLI model probing into `fetchProviderModels`.
  - Added `agy` (`cli://agy`) preset, `agy models` live discovery (`gemini-4-neon-*`, `claude-opus-5-5-*`, etc.), `--effort`/`--mode`/`--resume` flags, and `stream-json` NDJSON parser.
- **Stoa Web Consolidation (`apps/site`)**:
  - Replaced duplicated streaming client, OAuth PKCE, provider catalog, and regex Markdown renderer with `@stoa/inference/client` (gaining automatic secret masking + parameter negotiation + idle watchdog), `@stoa/inference/openrouter-oauth`, and `@stoa/core/markdown` (gaining LaTeX math parity; bundle 98 KB JS + 21 KB CSS).
- **Remote Screen Input Crash Fix & Live Multi-Display Sync (`apps/gateway/src/screen.ts`, `RemoteScreenModal.tsx`)**:
  - Fixed JXA `TypeError: env.objectForKey is not a function` when tapping/scrolling remote screen (removed erroneous `ObjC.unwrap` on `NSProcessInfo.processInfo.environment`).
  - Added active-display detection (`NSScreen.screens` + cursor bounds) with `-D <idx>` capture and global coordinate mapping for multi-monitor setups, and enabled live stream by default (`liveMode = true`) so desktop screen switches propagate immediately to mobile.

## Verification

- `bun scripts/verify-quality.ts` → 12/12 passed
- `bun run typecheck:packages && bun run typecheck:apps && bun run check` → 0 errors
- `bun run test:packages && bun run test:relay && (cd apps/site && bun run test && bun run build) && bun run eval:harness && bun run test && bun run build` → all green
