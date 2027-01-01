# 2027-01-01 — Fix Linux `E2BIG` When Spawning Large Embedded Gateway Scripts

## Root Cause
- Linux enforces a 128 KiB (`MAX_ARG_STRLEN`) limit on any single `argv` element passed to `posix_spawn`.
- Once `EMBEDDED_GATEWAY_SCRIPT` exceeded 128 KiB (~160 KiB), spawning Bun/Node via `-e <script>` failed on Linux with `E2BIG: argument list too long` (caught by `scripts/test-gateway-e2e.ts` on `ubuntu-24.04` CI, and affecting Linux desktop builds as well).

## Changes
- **`apps/stoa/src/platform.ts`**: Extended `jsRuntimeCommand(..., asFile)` and `spawnJsRuntime()` to write scripts larger than 64 KiB to a content-hashed `.mjs` file under `${getRuntimeBinDir()}/scripts/` on Unix (matching the existing Windows file-execution path) so large embedded scripts never hit `MAX_ARG_STRLEN`.
- **`scripts/test-gateway-e2e.ts` & `apps/gateway/src/gateway.test.ts`**: Executed gateway scripts via temporary `.mjs` files instead of inline `-e <script>` arguments, with automatic cleanup on exit.
- **`apps/stoa/src/js-runtime.test.ts`**: Added unit tests covering `jsRuntimeCommand(..., asFile = true)` on Linux for both Bun and Node.

## Verification
- Confirmed `bun run verify:all` (12/12 checks) passes locally and on Linux CI (`ubuntu-24.04`).
