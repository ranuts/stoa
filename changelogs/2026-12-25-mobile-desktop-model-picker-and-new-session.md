# Sync Desktop Ready Models to Mobile with Bottom-Sheet Model Picker & New-Session Sync

**Date:** 2026-12-25

## Highlights

- **Desktop Ready-Model Snapshot (`availableModels`)**: Desktop now publishes its ready-to-run models inside `RemoteDesktopSnapshot.availableModels` (`src/gateway.ts`, `src/controllers/lifecycle-controller.ts`), covering both downloaded/running Local GGUF models and configured/authorized CLI & Cloud providers.
- **E2EE Remote Model Switch & New-Session Sync**:
  - Added `select_model` and `new_session` remote commands across the Gateway stdout IPC (`src/gateway.ts`), Gateway HTTP/WS bridge (`src/gateway-script.ts`), Mobile client (`src/remote-client.ts`), and Desktop command handler (`App.tsx`).
  - Mobile can now switch the Desktop's active model or start a fresh Desktop thread with a chosen model, executing all inference and tools locally on Desktop over E2EE 5G Relay or LAN.
  - Tapping **New Chat** on Mobile while connected also syncs `new_session` to Desktop so new threads stay aligned across both devices.
- **Native Mobile Desktop-Model Picker (`RemoteModelSheet.tsx` + `Composer.tsx`)**:
  - Added a compact green-dot Desktop model pill inside the Mobile `Composer` toolbar when connected.
  - Built `src/components/RemoteModelSheet.tsx` as a swipe-down native Bottom Sheet grouped into **Downloaded Local Models** and **Authorized CLI & Cloud Models**, with 1-tap model switching and a 1-tap **New Chat** action per model (wired into `tabBarHidden` and Android `BackHandler`).
- **TopBar Pill Overflow Fix (`src/components/TopBar.tsx`)**: Added `overflow-hidden` to the mobile centered desktop pill and `shrink` to its `<Text>` so long desktop hostnames (`ranzhouhangs-MacBook-Pro`) truncate cleanly inside the pill border.

## Affected Files

- `src/gateway.ts`
- `src/gateway-script.ts`
- `src/remote-client.ts`
- `src/store/useAppStore.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/components/RemoteModelSheet.tsx`
- `src/components/Composer.tsx`
- `src/components/TopBar.tsx`
- `App.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: passed
- `bun scripts/test-gateway-e2e.ts`: passed
- `nsh check`: passed
- `nsh test`: passed
- `nsh package --target android --abi arm64-v8a`: built `.nsh/out/Stoa.apk`
- `bash scripts/package-macos.sh`: rebuilt and relaunched `/Applications/Stoa.app`
