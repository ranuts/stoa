# Stoa Mobile 3.0: Native 3-Tab Architecture, Remote Hub, Android BackHandler & Haptics

## Highlights

- **Native OS 3-Tab Navigation (`App.tsx`)**: Adopt `nsh/mobile`'s native `<TabBar>` (iOS `UITabBar` / Android Material 3 Expressive Navigation Bar) with 3 focused top-level destinations:
  1. **Chat (`对话`)**: Distraction-free conversation stream, history drawer, status pill, and floating-pill Composer.
  2. **Remote (`远程`)**: New first-class `MobileRemoteHub.tsx` elevating Desktop pairing (Camera QR + 1-tap clipboard + manual link), live Wi-Fi / 5G status, UU-style **Remote Screen & Control** hero CTA, pending desktop approvals banner, and multi-desktop management to a Level-0 tab.
  3. **Settings (`设置`)**: Embedded native Master-Detail inset-grouped list (Cloud Models, General & Appearance, Assistant & Memory, Privacy & Permissions, About) without modal overlays or duplicate network settings.
- **Auto-Hiding TabBar**: Automatically collapses the bottom `TabBar` when the soft keyboard opens, inside full-screen Remote Screen, inside pushed Settings detail pages, or while overlays/drawers are active.
- **Android Hierarchical `BackHandler` (`App.tsx`)**: Intercepts system back press in strict priority order: Remote Screen / Device Switcher / Modals → History Sidebar → Settings Detail → Return to Chat Tab → OS Exit.
- **Native `Haptics` & Touch Ergonomics (`src/mobile-haptics.ts`, `TopBar.tsx`, `RemoteScreenModal.tsx`, `EngineDrawer.tsx`)**: Added safe cross-platform haptic feedback (`selection`, `impact`, `notification`) across tab switches, chat send, remote screen clicks/long-presses, and pairing; upgraded mobile hit targets to 44–48px (`w-11 h-11`, `min-h-14` rows, `h-12 rounded-full` primary CTAs).

## Affected Files

- `App.tsx`
- `src/mobile-haptics.ts` (new)
- `src/components/MobileRemoteHub.tsx` (new)
- `src/components/SettingsHost.tsx`
- `src/components/EngineDrawer.tsx`
- `src/components/settings/shared.tsx`
- `src/components/TopBar.tsx`
- `src/components/Sidebar.tsx`
- `src/components/RemoteScreenModal.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- `nsh package --target android --abi arm64-v8a`: rebuilt `.nsh/out/Stoa.apk`
