# Fix Desktop Local Gateway Failing to Auto-Start After OTA Restart

## Root Cause
When Stoa Desktop applied an in-process OTA update (`applyDownloadedOta` -> `restartToPackage`), `registerBeforeOtaRestart` in `apps/stoa/App.tsx` did not stop the existing Local Gateway process before restarting. As a result, the newly started bundle's `autoStartGateway()` could collide with port `:11435` still releasing (or exceed the 3s health check timeout under heavy CPU load). Because `store.gatewayRunning` never reached `true`, `onExit` skipped `gatewayRestarter.ended()`, leaving the desktop app running with no Local Gateway and preventing mobile devices from connecting.

## Changes
- **Graceful gateway shutdown before OTA restart** (`apps/stoa/App.tsx`): Call `stopLocalGateway()` and wait 120ms inside `registerBeforeOtaRestart` on desktop so port `:11435` is released before `restartToPackage()`.
- **Automatic retry on initial `autoStartGateway()` failure** (`apps/stoa/src/controllers/engine-actions.ts`): Invoke `gatewayRestarter.ended()` if boot auto-start fails while `store.gatewayAutoStart()` is enabled.
- **More tolerant startup readiness window** (`apps/stoa/src/gateway.ts`): Increased `startLocalGateway()` health polling window from 3s (`20 × 150ms`) to 6s (`40 × 150ms`).

## Verification
- Passed `bun run verify:all` (12/12 checks)
- Published OTA build #31
