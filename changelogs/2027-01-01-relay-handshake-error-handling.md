# 2027-01-01 — Handle Relay WebSocket Handshake Errors Reliably Across Node.js Versions

## Changes
- **`apps/gateway/src/relay.ts`**: Routed pre-open WebSocket `error` events directly into `onDisconnect(1006)` (guarded by `isGone` and `try { sock.close() }`) so runtimes whose Undici WebSocket does not emit a follow-up `close` event after a rejected HTTP upgrade (e.g. Node 22 on Ubuntu 24.04) still call `explainRelayFailure()` and schedule reconnects.
- **`apps/stoa/src/gateway-script.ts`**: Rebuilt embedded gateway script via `bun apps/gateway/build.ts`.
- **`scripts/test-gateway-e2e.ts`**: Captured relay subprocess `stderr` and printed tail `stdout`/`stderr` on `until()` assertion failures for immediate CI diagnostics.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Confirmed `bun run verify:all` (12/12 checks) and `bun scripts/test-gateway-e2e.ts node` pass cleanly
