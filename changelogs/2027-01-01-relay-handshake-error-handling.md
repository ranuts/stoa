# 2027-01-01 — Handle Relay WebSocket Handshake Errors Reliably Across Node.js Versions

## Changes
- **`apps/gateway/src/relay.ts`**: Stopped calling `sock.close()` on `CONNECTING` WebSockets inside the `error` event handler (which caused Node 22 Undici to re-dispatch `error` recursively until `RangeError: Maximum call stack size exceeded`), guarded `error` with `isGone`, and deferred `explainRelayFailure()` to a fresh macrotask turn.
- **`apps/stoa/src/gateway-script.ts`**: Rebuilt embedded gateway script via `bun apps/gateway/build.ts`.
- **`scripts/test-gateway-e2e.ts`**: Captured relay subprocess `stderr` and printed tail `stdout`/`stderr` on `until()` assertion failures for immediate CI diagnostics.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Confirmed `bun run verify:all` (12/12 checks) and `bun scripts/test-gateway-e2e.ts node` pass cleanly
