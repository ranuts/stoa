# 2026-12-24 · SSD KV Slot Persistence, Zero-RAM Local RAG, Auto-Router & Apple MLX Engine

## Background

Closed the final four high-leverage local LLM bottlenecks: re-prefilling long docs after switching models, 26-second cold Prefills on pasted documents, manual model/Thinking switching, and 32 GB+ Apple Silicon MLX acceleration.

## File-Level Diff

- `src/client.ts`, `src/engine.ts`: Added `--slot-save-path`, `saveKvSlot`, `restoreKvSlot`, and `Apple MLX` (`mlx_lm.server`) backend support alongside `llama.cpp`.
- `src/router.ts`: Added zero-latency heuristic `recommendRoute` (vision -> 4B, debugging/concurrency/math -> Thinking ON 4096, >14K chars -> Cloud, standard edits -> Fast 9B).
- `src/rag.ts`: Added zero-RAM lexical chunk retriever (`applyLocalRagIfLong`) and rolling conversation compaction (`compactConversationHistory`).
- `src/types.ts`, `src/storage.ts`, `App.tsx`, `App.test.tsx`: Wired `Auto-Route`, `Local RAG`, `Engine: llama.cpp/mlx`, `Save KV` / `Load KV`, auto-save before model switches, and 8/8 passing tests.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 8/8 tests passed.
- `nsh build`: bundled cleanly to `.nsh/out`.
