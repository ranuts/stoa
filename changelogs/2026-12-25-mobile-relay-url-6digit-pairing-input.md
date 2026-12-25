# Support Direct Private Relay URL + 6-Digit Code Pairing on Mobile

## Highlights

- **Unified Relay URL + 6-Digit Code Pairing in `MobileRemoteHub.tsx`**:
  - Replaced stale LAN IP pre-fill with saved `customRelayUrl` pre-fill and clear placeholder (`Relay URL (https://...?key=...) or LAN IP` / `中继地址（https://...?key=...）或局域网 IP`).
  - Entering an `https://...` Relay URL automatically persists it to Keychain (`onSaveCustomRelayUrl`) and claims the 6-digit code via `POST /pair/claim` over E2EE 5G/Wi-Fi, while still supporting raw LAN IP fallback.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt `.nsh/out/Stoa.apk` (`14M`, `arm64-v8a`)
