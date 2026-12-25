# Multi-Desktop Device List & One-Tap Mobile Switcher

## Highlights
- **Hostname-Tagged Pairing Links (`src/gateway.ts`)**:
  - Embedded gateway now reports the desktop machine's clean hostname (`os.hostname()`, stripping `.local`) over IPC and includes `&name=<hostname>` in `getMobilePairingLink()`.
- **Multi-Desktop Keychain Persistence (`src/remote-client.ts`, `src/store/useAppStore.ts`, `src/controllers/lifecycle-controller.ts`)**:
  - Upgraded `RemoteDesktopConfig` to include `id` and `name`, added `loadSavedRemoteDevices()` / `saveRemoteDevices()` with automatic migration from legacy single-device Keychain entries, and backed `store.remoteDesktop` with a reactive `computed()` over `remoteDevices` + `activeRemoteDeviceId` so switching devices seamlessly reconnects WebSocket/LAN sync and Remote Screen to the new target.
- **TopBar Device Switcher & PrivacyTab Multi-Device List (`TopBar.tsx`, `PrivacyTab.tsx`, `App.tsx`)**:
  - Added a live `● <DeviceName> ▾` switcher pill in Mobile `TopBar` that opens a bottom sheet listing all paired computers, runs on-demand parallel `/stoa/v1/status` probes only when opened (0 background polling for inactive machines), and supports 1-tap switching or `+ Add Desktop`.
  - Upgraded Mobile `PrivacyTab` to list all paired computers with per-device active indicator, masked host (`5G Relay` / `LAN`), 1-tap switch, 2-step delete, and `Add Another Desktop from Clipboard`.

## Affected Files
- `src/gateway.ts`
- `src/remote-client.ts`
- `src/store/useAppStore.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/components/settings/shared.tsx`
- `src/components/settings/PrivacyTab.tsx`
- `src/components/TopBar.tsx`
- `App.tsx`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 45/45 passed
