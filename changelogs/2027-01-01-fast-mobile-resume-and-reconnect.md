# Fast Mobile Foreground Resume & Relay/LAN Reconnect Optimization

**Date**: 2027-01-01

## Summary

Eliminated the multi-second stalls when reopening Stoa Mobile from background or switching between Wi-Fi and 5G:

1. **Relay WebSocket handshake & reconnect latency (`apps/stoa/src/remote-client.ts`)**:
   - Split the `CONNECTING` handshake timeout (`HANDSHAKE_TIMEOUT_MS = 6_000`) from the post-open large-snapshot timeout (`FIRST_ANSWER_TIMEOUT_MS = 40_000`) so hung TCP SYNs on network transitions recover in 6s instead of 40s.
   - Reduced first-drop reconnect delay after a previously healthy socket closes from `1500–1900ms` to `120ms` (`FIRST_DROP_RETRY_MS`), and tightened exponential backoff to `800ms..12s`.
   - Reduced foreground dead-socket probe timeout from `2500ms` to `900ms`, and down to `350ms` when returning after `>= 15s` in the background (`AWAY_FAST_PROBE_MS`).
   - Replaced frozen mid-handshake sockets immediately on `check()`, and added `pause()` to stop background ping/retry backoff churn without dropping open sockets.
2. **LAN Wi-Fi zero-hang resume (`apps/stoa/src/controllers/phone-sync.ts`, `apps/stoa/src/remote-client.ts`)**:
   - Wired an `AbortController` into `fetchRemoteDesktopStatus` so backgrounding cleanly cancels in-flight polls without false offline errors and returning to foreground aborts any zombie request to probe at `0ms` (eliminating the previous `4s + 2.5s = 6.5s` freeze).
   - Reduced first transient LAN retry delay from `2500ms` to `800ms`.
3. **Desktop gateway relay wake-up (`apps/gateway/src/relay.ts`)**:
   - Added a `10s` handshake timeout, `250ms` first-drop retry after open disconnects, and capped desktop backoff at `15s`.
   - Rebuilt `apps/stoa/src/gateway-script.ts`.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Added regression tests in `apps/stoa/src/remote-connection.test.ts`
- Passed `bun run verify:all` (12/12 checks)
