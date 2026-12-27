# 2026-12-27 — Separate `src/inference/` and `src/harness/` Layers with Mechanical Boundary Guard

## Highlights

- **Dedicated model & tuning layer (`src/inference/`)**:
  - Moved `models.ts`, `presets.ts`, `engine.ts`, `fit.ts`, `hf-search.ts`, `model-file-download.ts`, `model-names.ts`, `kv-cache.ts`, `router.ts`, `provider-pool.ts`, `cloud-presets.ts`, `client.ts`, and their 5 colocated unit tests into `src/inference/` with `src/inference/README.md`.
  - Lifted `OpenAIToolDef` into `src/types.ts` (re-exported by `src/harness/tools/schema.ts`) so `src/inference/` has zero imports from `src/harness/`, `src/components/`, `src/controllers/`, or `src/store/`.
- **Dedicated agent execution shell (`src/harness/`)**:
  - Moved `harness.ts` (`src/harness/index.ts`), `tools/*` (`src/harness/tools/*`), `agent-runner.ts`, `tool-loop.ts`, `hitl.ts`, `approvals.ts`, `rag.ts`, `memory.ts`, `permissions.ts`, and their non-fixture unit tests (`agent-turn.test.ts`, `tool-safety.test.ts`, `whole-turn.test.ts`) into `src/harness/` with `src/harness/README.md`.
- **Mechanical boundary enforcement (`scripts/verify-quality.ts`)**:
  - Added check #11 rejecting any import from `src/inference/**` into `harness/`, `components/`, `controllers/`, or `store/`.
- **Zero behavior or contract changes**:
  - Shared root primitives (`types.ts`, `secret-mask.ts`, `e2ee.ts`, `gateway-*.ts`, `pin-pairing.ts`) and cross-workspace scripts (`gateway/`, `relay/`, `site/`, `ota/`) remain untouched.

## Verification

- `bun scripts/verify-quality.ts`: passed (including inference layer boundary guard)
- `bun run test:e2e`: passed
- `nsh check`: 0 errors
- `nsh test`: passed
