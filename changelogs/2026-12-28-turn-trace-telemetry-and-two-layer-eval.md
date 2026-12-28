# 2026-12-28 — Turn Trace Telemetry & Two-Layer `System ⇄ Eval` Harness Suite

## Highlights

- **Privacy-Safe Turn Trace Telemetry (`src/harness/trace.ts`, `src/harness/agent-runner.ts`, `src/harness/index.ts`)**:
  - Added `TurnTraceRecord`, `buildTurnTrace()`, `appendTurnTrace()` (persisted under `${process.dataDir}/traces/turns.jsonl` with automatic 2 MB compaction and `maskSecretsForCloud()` error sanitization — never logs raw user text or secrets), `readTurnTraces()`, and `summarizeTurnTraces()`.
  - Captures route target, resolved model, router kind, failover source, KV prefix `cacheHitRatio`, TTFT/prompt/decode `predTps`, tool call success/failure breakdown, `repetitionLoop` trips, and `isRegenerate` (implicit negative-feedback signal) on both completed and failed turns.
- **Layer B Deterministic Stoa Harness Golden Eval (`scripts/eval-harness.ts`, `bun run eval:harness`)**:
  - Offline (<1s) production-path regression suite scoring five pillars: Auto-Router accuracy (16 labeled CN/EN prompts), structure-aware RAG recall & balanced fenced-code integrity, rolling history compaction, dynamic tool pruning & sensitive-path sandbox, and hardware auto-tuner (`>32K` draft step-down) + streaming repetition guard.
  - Supports `--json <path>` baseline snapshots and `--diff <baseline.json>` delta reporting.
- **Layer A Upgraded Golden Eval v1 (`scripts/bench-local.ts`, `bun run bench:local`)**:
  - Aligned 1:1 with `chaxus/arche/tools/local_bench.py` (`cn-rewrite`, `ts-race`, `json-strict`, `long-recall`), adding automatic HTTP-400 optional-parameter downgrade, server PID RSS peak sampling, `--json`, `--diff`, and offline `--self-test`.
- **Real Bug Caught by Layer B Eval (`src/harness/rag.ts`)**:
  - `eval:harness` immediately exposed that `applyLocalRagIfLong()` dropped 100% of middle excerpts whenever the tight budget (`~2000–3500` chars, such as during context-overflow retries) left less `room` than the fixed 520-char `chunkDocument` size. Fixed by scaling middle `chunkSize`/`overlap` dynamically to available `room` with safe first-excerpt fallback.
- **Trace Dashboard & Unit Tests (`scripts/inspect-traces.ts`, `bun run eval:traces`, `src/harness/trace.test.ts`)**:
  - Added CLI dashboard summarizing real `turns.jsonl` logs and deterministic unit tests for trace telemetry.

## Verification

- `bun scripts/verify-quality.ts`: passed (11/11, including inference boundary check)
- `bun run eval:harness`: 5/5 passed (100.0%)
- `bun run bench:local -- --self-test`: 4/4 passed
- `bun run test:e2e`: passed
- `nsh check`: 0 errors
- `nsh test`: 392/392 passed
