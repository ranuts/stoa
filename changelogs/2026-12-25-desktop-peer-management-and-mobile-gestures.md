# Many-to-Many Desktop Connected Device Management & Mobile Native Touch Gestures

## Highlights

- **Desktop Connected Mobile Devices Management (`gateway-script.ts`, `gateway.ts`, `remote-client.ts`, `NetworkTab.tsx`)**:
  - Stoa Mobile now attaches client identity headers (`X-Stoa-Client-Id`, `X-Stoa-Device-Name`, `X-Stoa-Platform`) on `/stoa/v1/*` requests.
  - The embedded gateway tracks active mobile peers in real time, prunes stale sessions automatically, enforces per-device revocation (`403 Device disconnected by desktop`) over stdin IPC, and streams live `__stoa_peers` updates to the desktop store.
  - Desktop `Settings → Network & Sync` now displays **Connected Devices (N)** with live status dots, device names, Wi-Fi/5G transport, 2-step **Disconnect** (`断开`) per device, and a 2-step **Reset QR Code** (`重置配对码`) button that rotates the Companion token and invalidates all previous QR links.
- **Native Mobile Touch Gestures (`App.tsx`, `DeviceSwitcherSheet.tsx`, `AskUserModal.tsx`, `RemoteScreenModal.tsx`)**:
  - **Edge Swipe Drawer**: Right-swipe from the left edge (`origin.x < 56`) on mobile Chat opens the History Sidebar; left-swipe on the open Sidebar closes it.
  - **Bottom Sheet Swipe-Down Dismiss**: Swiping down on `DeviceSwitcherSheet` and `AskUserModal` dismisses smoothly with haptic confirmation.
  - **Remote Screen Pinch-to-Zoom**: Two-finger `onPinchEnd` on `RemoteScreenModal` toggles between fit-to-screen and 1:1 zoomed panning.

## Affected Files

- `src/gateway-script.ts`
- `src/gateway.ts`
- `src/remote-client.ts`
- `src/store/useAppStore.ts`
- `src/controllers/engine-actions.ts`
- `src/components/settings/shared.tsx`
- `src/components/SettingsHost.tsx`
- `src/components/settings/NetworkTab.tsx`
- `App.tsx`
- `src/components/DeviceSwitcherSheet.tsx`
- `src/components/AskUserModal.tsx`
- `src/components/RemoteScreenModal.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
