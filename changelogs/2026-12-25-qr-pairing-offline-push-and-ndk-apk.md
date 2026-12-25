# Zero-Dep QR Pairing, Offline Relay Push Webhooks & Android NDK Slimming

## Highlights
- **Zero-Dependency QR Code Pairing (`src/qr.ts`, `src/qr.test.ts`, `src/components/settings/PrivacyTab.tsx`)**:
  - Implemented a pure TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1–12 up to 367 UTF-8 bytes) and crisp vector SVG data URL renderer (`renderQrSvgDataUrl`) with zero external dependencies.
  - Added a 1-click **QR Code** button right next to **Copy Pair Link** in Desktop `Privacy & Access` so iPhone/Android cameras can scan `stoa://pair?...` and auto-pair in 1 tap.
- **Offline Mobile Push Webhook in Relay (`relay/src/index.ts`, `relay/README.md`)**:
  - Added optional `PUSH_WEBHOOK_URL` Worker secret support (compatible with Bark, ntfy, Gotify, Pushover, or APNs/FCM gateways): when Desktop finishes a reply or requests an HITL tool approval and zero mobile WebSockets are connected, `StoaRoom` automatically posts `{ title, body, source, ts }` to the owner's webhook.
  - Deployed updated `stoa-relay` to `https://stoa-relay.chaxus.com`.
- **Android NDK Tree-Shaking Build**:
  - Installed Android NDK (`ndk;30.0.16248370`) via `sdkmanager` and rebuilt `.nsh/out/Stoa.apk` (`arm64-v8a`).

## Affected Files
- `src/qr.ts`
- `src/qr.test.ts`
- `src/components/settings/PrivacyTab.tsx`
- `relay/src/index.ts`
- `relay/README.md`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> all tests passed (including new `src/qr.test.ts`)
- Deployed `stoa-relay` to `https://stoa-relay.chaxus.com`
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
