# Holistic Audit Fixes: Relay Security, LAN E2EE, Delta Sync, OTA Headers & Dark-Mode Contrast

**Date:** 2026-12-25

## Highlights

- **P0 Relay Security & Delta-Sync Fixes (`relay/src/index.ts`, `src/gateway-script.ts`, `src/remote-client.ts`, `src/e2ee.ts`)**:
  - Blocked `/room/<roomId>/<subPath>` from reaching internal `/__pair/*` routes or `pair-*`/`rl-ip-*` Durable Objects.
  - Enforced per-IP brute-force rate limiting on `/pair/claim` via dedicated `rl-ip-<ip>` DO and made 6-digit pairing codes strictly single-use (`this.pairRecord = null` on claim).
  - Tagged delta state envelopes with `delta: true` so Relay broadcasts streaming deltas without overwriting `this.latestState` (full `sessions` preserved for new/reconnecting mobile clients), and pushed full state (`sendStateNow(true)`) on Desktop WS `open`.
  - Encrypted LAN `GET /stoa/v1/status` with `E2EE_KEY` and returned `e2eeKey` in `POST /stoa/v1/pair-pin` (fixing blank state after LAN QR pairing), added 3-minute `_ts` anti-replay verification on Desktop command decryption, and allowed stale timestamps on cached Relay `state` snapshots.
  - Awaited `ensureMobileClientId()` before opening Mobile Relay WebSocket (eliminating `mob-pending` cold-start peer duplication).
  - Mapped virtual aliases (`stoa/auto`, `stoa/code`, `stoa/reasoning`) in Gateway Anthropic `/v1/messages` direct passthrough.
- **P0 OTA Publishing & Cache Headers (`scripts/publish-ota.ts`, `site/public/_headers`, `site/scripts/build.ts`, `src/ota-updater.ts`)**:
  - Sorted `.nshpkg` files numerically by build number (preventing `#10 < #9` delta-patch bugs) and pruned old packages beyond the last 3 builds.
  - Added `site/public/_headers` (`Cache-Control: no-cache, no-store, must-revalidate` for `/ota/latest.json` & `.sig`; `immutable` for `.nshpkg`/`.nshpatch`) and copied it into `site/dist/_headers`.
  - Fixed quiet background OTA checks not to trigger unprompted restarts and cleared `otaReadyInfo` on download failure.
- **P0/P1 UI Contrast, Pool & Docs Fixes (`MobileRemoteHub.tsx`, `RemoteModelSheet.tsx`, `NetworkTab.tsx`, `EngineDrawer.tsx`, `provider-pool.ts`, `agent-runner.ts`, `keychain.ts`, `README.md`, `README.zh-CN.md`)**:
  - Switched `bg-accent` CTA text/icons in `MobileRemoteHub.tsx` and `RemoteModelSheet.tsx` from `primary-foreground` (near-black in dark mode) to `accent-foreground` (`#ffffff`), converted filter lists to `computed()`, and separated nested buttons in `RemoteModelSheet.tsx`.
  - Guarded `NetworkTab.tsx` Claude Code copy when Gateway is stopped, hid OTA check on Web in `EngineDrawer.tsx`, merged hydrated `provider-pool.ts` counts safely, recorded local/non-failover failures and stopped overriding cloud `enableThinking` in `agent-runner.ts`, ensured Windows DPAPI parent directory exists in `keychain.ts`, and fixed stale iOS 404 / mobile pairing paths in READMEs.

## Verification

- `bun scripts/verify-quality.ts`: passed
- `bun scripts/test-gateway-e2e.ts`: passed
- `nsh check` & `nsh test`: passed
- `bun scripts/publish-ota.ts`: built, signed & deployed OTA `#6` with `_headers` to `https://stoa.chaxus.com/ota/`
