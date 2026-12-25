# Per-Session KV LRU Cache, Notification-Collab Delta Sync, Quote Reply, Gateway E2E & SettingsHost

**Date**: 2026-12-25  
**Scope**: `perf(local)` / `feat(collab)` / `test(gateway)` / `refactor(ui)`

## Highlights

1. **Per-Session LRU KV Slot Auto-Caching (`src/kv-cache.ts`)**
   - Added `SessionKvSlotManager` (LRU capacity = 3) with deterministic sanitized filenames (`stoa-sess-<id>.bin`) and serialized save/restore transitions.
   - Wired into `src/controllers/lifecycle-controller.ts` so switching between warm local conversations automatically saves the outgoing KV slot and restores the incoming slot, cutting multi-thread local TTFT from seconds to milliseconds.

2. **Notification Center × Mobile-Desktop Collaboration Linkage & Quote Reply**
   - Wired Mobile WebSocket reconnect delta-sync (`src/controllers/lifecycle-controller.ts`): when reconnecting after a Wi-Fi/5G drop, Stoa immediately pulls the latest desktop state and posts a tap-to-jump catch-up notification into the Notification Center (escalating to an OS alert if a HITL approval is waiting).
   - Added 1-click **Quote Reply** (`> ...`) on assistant messages in `MessageList.tsx` & `App.tsx`.

3. **Real Localhost Gateway E2E Test & `SettingsHost` Extraction**
   - Added `src/gateway.e2e.test.ts` spinning up the real `EMBEDDED_GATEWAY_SCRIPT` on localhost against a mock OpenAI upstream to verify 401 auth enforcement, 403 cross-origin `Origin` blocking, `/v1/models`, and `/v1/messages` Anthropic Messages API round-trip translation.
   - Extracted the ~255-line `<EngineDrawer>` wiring from `App.tsx` into `src/components/SettingsHost.tsx`, reducing `App.tsx` below 970 lines.

## Verification

- `bun scripts/verify-quality.ts` — pass
- `nsh check` — pass (0 errors)
- `nsh test` — pass (65/65 tests including `kv-cache.test.ts` and `gateway.e2e.test.ts`)
- `nsh build` & `bash scripts/package-macos.sh` — pass
