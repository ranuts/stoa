# 2026-12-28 — Plan B Full Monorepo (`apps/*` + `packages/*`) & Comprehensive Package READMEs

## Highlights

- **Standard `apps/*` + `packages/*` Monorepo Layout**:
  - Moved the native NSH application (`App.tsx`, `App.test.tsx`, `nsh.json`, `tsconfig.json`, `src/`, `assets/`, `locales/`, `skills/`) into `apps/stoa/` with its own `@stoa/app` manifest (`apps/stoa/package.json`).
  - Moved all sibling deployables into `apps/`: `apps/gateway/`, `apps/relay/`, `apps/site/`, and `apps/ota/`.
  - Kept runtime-agnostic shared packages under `packages/`: `@stoa/core`, `@stoa/inference`, and `@stoa/eval`.
- **Migrated Relay Tests to Standalone `bun:test`**:
  - Switched `apps/relay/index.test.ts` from `nsh/test` to `bun:test` and wired `"test": "bun test"` in `apps/relay/package.json` + root `bun run test:relay` so relay DO tests run cleanly in ~60 ms independent of the `nsh` app directory.
- **Updated All Build, Packaging, OTA, Quality & CI Plumbing**:
  - Updated `apps/gateway/build.ts`, `apps/gateway/src/*.ts`, `scripts/verify-quality.ts`, `scripts/test-gateway-e2e.ts`, `scripts/publish-ota.ts`, `scripts/package-macos.sh`, `scripts/package.sh`, `scripts/package-dmg.sh`, `scripts/package-windows.ps1`, `.github/workflows/build-all.yml`, `.gitignore`, and `AGENTS.md`.
- **Dedicated READMEs for Every App & Package**:
  - Added detailed documentation for `packages/core/README.md`, `packages/inference/README.md`, `packages/eval/README.md`, `apps/stoa/README.md`, `apps/gateway/README.md`, `apps/site/README.md`, `apps/ota/README.md`, and updated root `README.md` / `README.zh-CN.md` with a full workspace map.

## Verification

- `bun install`: passed
- `bun scripts/verify-quality.ts`: passed (12/12)
- `bun run test:packages`: 5/5 passed
- `bun run test:relay`: 14/14 passed
- `bun run eval:harness`: 5/5 passed (100.0%)
- `bun run bench:local -- --self-test`: 4/4 passed
- `bun run test:e2e`: passed
- `bun run check`: 0 errors
- `bun run build`: succeeded
- `bun run test`: 378/378 passed (`apps/stoa` via `nsh test`)
- `apps/gateway` typecheck, `apps/relay` typecheck & 14/14 tests, `apps/site` typecheck, tests & build: all passed
