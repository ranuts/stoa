# `@stoa/eval`

Two-layer `System ⇄ Eval` verification suite and Turn Trace observability CLI for Stoa.

Every harness, router, quantization, or engine change should be verified through this package with repeatable numbers and `--diff` comparisons against saved baselines.

## What Is Inside

### 1. Layer A — Golden Eval v1 for Live Local Engines (`src/bench-local.ts`)

Tests any local OpenAI-compatible inference server (`llama-server`, `mlx_lm.server`, `fermion serve`, `inferrax`, `LocalMaxxer`, `Ollama`) across four real-world tasks aligned 1:1 with `chaxus/arche/tools/local_bench.py`:

| Task ID | What It Verifies |
| --- | --- |
| `cn-rewrite` | Chinese contract currency swap (`EUR -> USD`) while preserving negation clauses (`尚未批准` / `未批准`) |
| `ts-race` | TypeScript async race-condition debugging (`AbortController` / request sequence guard) |
| `json-strict` | Strict JSON tool-call schema adherence (valid JSON, exact keys & types) |
| `long-recall` | 12K+ char needle retrieval (`6.6 MB`) + repetition-loop survival via `@stoa/inference`'s `createRepetitionGuard` |

Features: automatic HTTP-400 optional-parameter downgrade, server PID peak RSS sampling (`lsof` + `ps`), `--json <path>` archival, `--diff <baseline.json>` regression deltas, and offline `--self-test`.

```bash
# Offline end-to-end self-test (ephemeral Bun SSE server)
bun run bench:local -- --self-test

# Live engine run + archive baseline
bun run bench:local -- --url http://127.0.0.1:8080 --model local --json /tmp/llama-9b.json

# Compare an ultra-low-bit engine against saved baseline
bun run bench:local -- --url http://127.0.0.1:8000 --model neutrino-2 --ultra-low-bit --diff /tmp/llama-9b.json
```

### 2. Layer B — Deterministic Stoa Harness Eval (`src/eval-harness.ts`)

Runs offline in under 1 second against real production code paths across five Track 1 pillars:

1. `router-accuracy` — 16 labeled CN/EN prompts against `@stoa/inference/router`
2. `rag-recall-and-fences` — structure-aware RAG needle recall, balanced fenced code blocks, and tight-budget middle compaction
3. `history-compaction` — rolling multi-turn compaction preserving latest turns and budget
4. `tool-pruning-and-sandbox` — readonly mutating-tool removal, workspace-less FS pruning, and `.env` / `~/.ssh` path blocking
5. `tuner-and-loop-guard` — hardware auto-tuner (`>32K` draft cutoff, low-bit penalties, `fermion` routing) and streaming repetition circuit breaker

```bash
bun run eval:harness
bun run eval:harness -- --json /tmp/harness-base.json
bun run eval:harness -- --diff /tmp/harness-base.json
```

### 3. Turn Trace Observability Dashboard (`src/inspect-traces.ts`)

Reads Stoa's privacy-safe `turns.jsonl` trace log (emitted automatically by `apps/stoa/src/harness/trace.ts`) and prints route split, average KV prefix cache hit ratio, average decode `tok/s`, tool failure count, repetition-loop count, and regenerate rate (implicit dissatisfaction).

```bash
bun run eval:traces
bun run eval:traces -- --file /path/to/turns.jsonl --limit 200
```
