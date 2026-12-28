# 2026-12-28 — Plan A Bun Workspace Monorepo (`@stoa/core`, `@stoa/inference`, `@stoa/eval`)

## Highlights

- **Incremental Bun Workspace Architecture (Plan A)**:
  - Enabled `"workspaces": ["packages/*"]` in root `package.json` while keeping root `nsh.json`, `App.tsx`, `scripts/publish-ota.ts`, `scripts/package-*.sh`, and 5-platform CI workflows intact with zero path churn.
  - Verified natively that `nsh check`, `nsh test`, and `nsh build` resolve Bun `workspace:*` packages cleanly without extra build steps.
- **Zero-`nsh` Pure Workspace Packages (`packages/*`)**:
  - **`@stoa/core` (`packages/core/`)**: canonical domain types (`types.ts`) and outbound secret masking / context overflow detection (`secret-mask.ts`), plus standalone Bun tests (`core.spec.ts`).
  - **`@stoa/inference` (`packages/inference/`)**: extracted 12 pure TypeScript inference modules (`models`, `model-names`, `fit-math`, `backends`, `presets`, `router`, `stream-guard`, `auto-tuner`, `client`, `cloud-presets`, `kv-cache`, `hf-search`) with zero `nsh` / OS-process coupling, leaving only OS adapters (`engine.ts`, `fit.ts` sysctl probe, `model-file-download.ts`, `provider-pool.ts`) and thin re-export shims under `src/inference/`. Includes standalone Bun tests (`inference.spec.ts`).
  - **`@stoa/eval` (`packages/eval/`)**: hosts Layer A Golden Eval v1 (`bench-local.ts`), Layer B Harness Eval (`eval-harness.ts`), and the Turn Trace dashboard (`inspect-traces.ts`), wired from root `package.json` (`bench:local`, `eval:harness`, `eval:traces`, `test:packages`) with backwards-compatible `scripts/` shims.
- **Mechanical Boundary Enforcement (`scripts/verify-quality.ts`)**:
  - Extended zero-escape scanning to `packages/**/*.ts` and added Check #12 mechanically rejecting any `nsh`, `process`, or `src/` import inside `packages/core/src/**` and `packages/inference/src/**`.

## Verification

- `bun install`: resolved all workspace packages cleanly
- `bun scripts/verify-quality.ts`: passed (12/12)
- `bun run test:packages`: 5/5 pure-Bun package tests passed (<50 ms)
- `bun run eval:harness`: 5/5 passed (100.0%)
- `bun run bench:local -- --self-test`: 4/4 passed
- `bun run test:e2e`: passed
- `nsh check`: 0 errors
- `nsh test`: 392/392 passed
- `nsh build`: succeeded
