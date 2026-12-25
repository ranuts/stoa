# OTA Strip-Debug Bytecode Reduction, Stale Patch Pruning & Desktop Lazy-Loading

**Date:** 2026-12-25

## Highlights

- **Smaller `.nshpkg` OTA Packages (`scripts/publish-ota.ts`)**:
  - Enabled `nsh publish --strip-debug` to strip QuickJS bytecode line/column debug tables from production OTA packages, shrinking full `.nshpkg` download size and speeding up bytecode loading.
  - Added automatic cleanup of stale `.nshpatch` files from older builds in `site/public/ota/` before Cloudflare deployment, while preserving `--previous-package` binary delta patches (~64 KB for `#5 → #6`).
- **Deferred Desktop-Only Module Loading (`src/agent-runner.ts`, `src/controllers/lifecycle-controller.ts`)**:
  - Lazy-loaded `src/cli-backend.ts` (37 KB) via dynamic `import()` only when invoking `cli://` backends, and lazy-loaded `src/storage-maintenance.ts` (20 KB) only on Desktop startup — reducing Mobile startup evaluation and memory footprint.

## Affected Files

- `scripts/publish-ota.ts`
- `src/agent-runner.ts`
- `src/controllers/lifecycle-controller.ts`

## Verification

- `bun scripts/verify-quality.ts`: passed
- `nsh check` & `nsh test`: passed
- `bun scripts/publish-ota.ts`: published stripped OTA `#7` + binary delta patch to `https://stoa.chaxus.com/ota/`
