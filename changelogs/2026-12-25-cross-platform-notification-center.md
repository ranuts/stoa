# Cross-Platform Notification Center & Native OS Badge Sync

## Highlights
- **Unified Cross-Platform Notification Service (`src/notifications.ts`)**:
  - Built persistent in-app notification inbox (`stoa.notifications.v1`, up to 60 entries) with 5 structured categories (`reply`, `approval`, `error`, `task`, `system`), 2-second duplicate suppression, reactive `unreadNotificationCount`, and automatic native OS app icon badge synchronization (`Notifications.setBadge`) across macOS Dock, iOS Home Screen, Windows Taskbar, and Android Launcher.
  - Supports native OS notification banners (`Notifications.show`) with explicit permission probing (`Notifications.permission`) and 1-click permission request (`Notifications.requestPermission`).
- **In-App Notification Center & TopBar Bell (`src/components/NotificationCenterModal.tsx`, `src/components/TopBar.tsx`, `assets/icons/bell.svg`)**:
  - Added a Lucide monochrome Bell icon with a sleek `w-2 h-2` cutout dot badge in `TopBar` across Desktop and Mobile, and removed the redundant TopBar Share/Export icon (keeping Export Markdown in Sidebar `···` menus & macOS Menu Bar).
  - Built Linear/Vercel-grade `NotificationCenterModal` (transparent click-outside backdrop on Desktop with explicit `h-[440px]` so the feed never collapses to 0px, responsive `h-[72%]` bottom sheet on Mobile), segmented filter control (`All / Unread / Alerts`), tinted 28px category icon tiles, 1-click OS notification enable banner, Mark All Read / Clear actions, relative timestamps, and tap-to-jump directly to the originating chat session.
- **End-to-End Event Wiring (`App.tsx`, `src/controllers/engine-actions.ts`, `src/controllers/lifecycle-controller.ts`)**:
  - Automatically archives transient toasts (`showNotice`), desktop & mobile HITL tool approvals (`osNotify: true`), background model replies, model download completions, and remote desktop completion/approval alerts so no message or event is ever missed.

## Affected Files
- `assets/icons/bell.svg`
- `src/components/Icon.tsx`
- `src/notifications.ts`
- `src/notifications.test.ts`
- `src/components/NotificationCenterModal.tsx`
- `src/components/TopBar.tsx`
- `App.tsx`
- `src/controllers/engine-actions.ts`
- `src/controllers/lifecycle-controller.ts`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 55/55 passed
- Repackaged and relaunched `/Applications/Stoa.app` and rebuilt `Stoa.apk`
