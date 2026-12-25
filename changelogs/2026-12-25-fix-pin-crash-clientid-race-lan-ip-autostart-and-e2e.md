# Fix 6-Digit PIN Crash, clientId Race, LAN IP Ranking, Gateway Auto-Start & E2E Tests

## Highlights

- **Fix P0 `POST /stoa/v1/pair-pin` `ReferenceError` (`src/gateway-script.ts`)**: Replaced undefined `hostName` with `cleanHostName` so 6-digit PIN pairing returns valid HTTP 200 JSON reliably.
- **Fix Mobile `clientId` Cold-Start Race & PIN Un-Revocation (`src/remote-client.ts`, `src/gateway-script.ts`)**:
  - Hydrate persisted `stoa_mobile_client_id_v1` from `Storage` before generating/writing a fresh ID, keeping mobile identity stable across restarts.
  - Send `X-Stoa-Client-Id` in `pairDesktopByPin()` and un-revoke that client ID upon valid 6-digit PIN verification so previously disconnected phones can seamlessly re-pair.
- **Gateway Reliability & Desktop Auto-Start (`src/gateway.ts`, `src/gateway-script.ts`, `src/storage.ts`, `src/store/useAppStore.ts`, `src/controllers/engine-actions.ts`, `src/controllers/lifecycle-controller.ts`)**:
  - Ranked `detectLanIpv4()` to prefer physical RFC1918 interfaces (`en0`/`en1`/`wlan*`/`eth*`) and exclude Clash/Surge fake-IP TUN (`198.18.*`), APIPA (`169.254.*`), and virtual bridges.
  - Guarded `opts.onExit?.()` inside `if (gatewayChild === child)` and cleared `activePairPin` in `stopLocalGateway()`.
  - Persisted `gatewayAutoStart` so restarting Desktop Stoa automatically resumes Phone Connection when previously enabled.
- **Mobile & Desktop UX Polish (`RemoteScreenModal.tsx`, `WelcomeStage.tsx`, `MobileRemoteHub.tsx`, `NetworkTab.tsx`, `MessageList.tsx`)**:
  - Ignored empty `dataUrl` frames in LAN `RemoteScreenModal` polling/tap refresh to eliminate mid-tap `"Connecting…"` flashes, removed unused `keymap` import, and added light haptics to quick/scroll keys.
  - Updated `WelcomeStage` mobile CTA to route directly to the 6-digit PIN form; added distinct **Re-pair** label, Cancel button on Add form, and localized `"OR"` divider in `MobileRemoteHub`; always show LAN IP inside the 6-digit PIN badge on Desktop `NetworkTab`; fixed `viewportHeight` declaration order in `MessageList`.
- **Automated Test Coverage (`scripts/test-gateway-e2e.ts`, `App.test.tsx`)**:
  - Added live Bun E2E coverage for `POST /stoa/v1/pair-pin` (401/200), `revoke_peer` (403), and PIN un-revocation (200), plus unit test coverage for single-brace `{count}` / `{name}` i18n interpolation.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `bun scripts/test-gateway-e2e.ts`: live localhost Gateway E2E passes on Bun (including `/pair-pin` & `revoke_peer`)
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
