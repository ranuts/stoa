# 2026-12-28 — macOS Lock-Screen View & Password Unlock via Local Screen Sharing (RFB)

## Summary
- Enabled macOS desktop lock-screen viewing and Secure Input password unlocking from Mobile Companion by bridging macOS's built-in Screen Sharing (`screensharingd` on `127.0.0.1:5900`) over a zero-dependency RFB 3.8 client in `apps/gateway`.

## Changes
- **Protocol (`packages/core/src/protocol/gateway-protocol.ts`)**: Added optional `rfbUsername`/`rfbPassword` to `GatewayConfig` and `{ type: "rfb_credentials", username, password }` to `GatewayMessage` (delivered strictly via stdin, never CLI args).
- **Gateway (`apps/gateway/src/rfb-client.ts`, `screen.ts`, `settings.ts`, `main.ts`)**:
  - Implemented a pure-TypeScript loopback-only RFB 3.8 client supporting Apple Diffie-Hellman (Type 30), VNC Auth (Type 2), Raw (0), Zlib (6), DesktopSize (-223), `PointerEvent`, and `KeyEvent`, with 60s idle disconnect and top-down 32-bit BGRA → BMP → `sips` JPEG conversion.
  - Wired `captureScreenFrame()` and `executeScreenInput()` to prefer RFB when credentials are configured, with automatic fallback to `screencapture` + JXA when unconfigured or Screen Sharing is disabled.
  - Rebuilt `apps/stoa/src/gateway-script.ts`.
- **Desktop App (`apps/stoa/src/keychain.ts`, `gateway.ts`, `controllers/engine-actions.ts`, `storage-maintenance.ts`, `components/settings/NetworkTab.tsx`, `components/SettingsHost.tsx`, `locales/{en,zh-CN}.json`)**:
  - Stored Screen Sharing credentials in macOS Keychain (`screen-sharing-rfb` slot), included in `clearAllStoredCredentials()` and hot-pushed to the running gateway without restart.
  - Added collapsible **Lock-screen view & unlock (macOS Screen Sharing)** settings under **Settings → Phone & API** on macOS desktop with a one-click button to open macOS Sharing settings.
- **Tests (`apps/gateway/src/rfb-client.test.ts`)**: Added unit & loopback mock RFB 3.8 server tests covering Apple DH crypto, VNC DES-ECB, BMP encoding, keysym mapping, Raw/Zlib capture, pointer/key input, auth failure, and unavailable port handling.
