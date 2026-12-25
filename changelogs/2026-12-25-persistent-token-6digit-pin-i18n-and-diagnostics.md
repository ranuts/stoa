# Persistent Companion Token, 6-Digit LAN PIN Pairing, i18n Interpolation Fix & Mobile Offline Diagnostics

## Highlights

- **Persistent Companion Token in Keychain (`src/gateway.ts`, `src/controllers/engine-actions.ts`)**:
  - Persist `companionToken` in Keychain (`gateway-companion-token`) across Desktop restarts and upgrades so paired phones never drop to `401 Offline` after restarting `Stoa.app`.
  - Clicking **Reset QR Code** (`重置配对码`) explicitly forces rotation (`forceRotate = true`) while keeping the Developer API `authToken` intact.
- **6-Digit LAN PIN Pairing — Zero QR Friction on Android (`src/gateway.ts`, `src/gateway-script.ts`, `src/remote-client.ts`, `NetworkTab.tsx`, `MobileRemoteHub.tsx`)**:
  - Desktop Gateway generates a 6-digit numeric PIN (`pairPin`) and exposes rate-limited `POST /stoa/v1/pair-pin` (max 6 attempts/min/IP, constant-time compare) returning the Companion token + hostname.
  - Desktop `NetworkTab.tsx` displays the formatted 6-digit PIN (`482 910`) alongside the LAN IP and QR code.
  - Mobile `MobileRemoteHub.tsx` leads with a clean 2-field **IP + 6-Digit Code** pairing form (plus 1-tap clipboard & manual link fallback), solving Android system cameras/WeChat not auto-launching `stoa://` links.
- **Fix Single-Brace `{key}` i18n Interpolation (`src/i18n.ts`)**:
  - Updated `tr()` to interpolate both `{{key}}` and `{key}` placeholders, fixing `已连接手机（{count}）` and 25+ other locale strings across EN/ZH.
- **Deduplicated Mobile Remote Hub & Real Offline Diagnostics (`MobileRemoteHub.tsx`, `lifecycle-controller.ts`, `useAppStore.ts`)**:
  - When only 1 computer is paired, stop repeating it in a second "Paired Computers" list below the hero card.
  - Surface exact offline causes (`errorTokenExpired`, `errorRevoked`, `errorUnreachable`) and a 1-tap **Retry Connection** (`立即重连`) button.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `bun scripts/test-gateway-e2e.ts`: live localhost Gateway E2E passes on Bun
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
