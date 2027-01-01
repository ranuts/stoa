# Polish Remote Screen Status Bar, Permission Settings Links, and Modular Cleanup

Date: 2027-01-01

## Highlights

1. **Remote Screen Light-Mode Status Bar Contrast**
   - Wrapped `RemoteScreenModal` (`apps/stoa/src/components/RemoteScreenModal.tsx`) in NSH's `<Dialog>` with `statusBar={{ foreground: "light" }}` and `android={{ statusBarTranslucent: true }}`, ensuring status bar icons remain legible over the full-screen dark remote viewport even when the OS is in light theme.

2. **One-Tap System Settings Link for Denied Mobile Permissions**
   - Added an optional inline action button (`NoticeAction`) to the app notice banner (`notice-duration.ts`, `useAppStore.ts`, `ModalHost.tsx`, `App.tsx`) and localized `"Open Settings"` / `"前往系统设置"` (`notify.openSystemSettings`).
   - Wired `AppSettings.available()` / `AppSettings.open()` for permanently denied mobile permissions:
     - Camera capture permission denied (`App.tsx`)
     - Native mobile speech recognition / microphone permission denied (`controllers/voice-controller.ts`)
     - OS notification permission denied in Settings → Alerts (`components/settings/AlertsCard.tsx`)

3. **Helper Deduplication & Large-Module Decomposition**
   - Consolidated duplicated utility helpers into `apps/stoa/src/platform.ts`: `safeHomedir()` (with `process.env.HOME` fallback), `escapePsSingle()`, and `sanitizeSlug()`, replacing ad-hoc duplicates across `keychain.ts`, `runtime-installer.ts`, `inference/engine.ts`, `voice.ts`, `harness/tools/os-sandbox.ts`, `harness/tools/sandbox.ts`, `storage.ts`, and `cli-backend.ts`.
   - Extracted focused modules to reduce monolith file sizes without changing public APIs:
     - `apps/stoa/src/cli-stream-parsers.ts` — pure CLI auth, model discovery, and NDJSON stream parsers extracted from `cli-backend.ts` (re-exported for full compatibility).
     - `apps/stoa/src/controllers/mobile-back-handler.ts` — Android native back-button priority stack extracted from `App.tsx`.
     - `apps/site/src/web-views.ts` — HTML view renderers extracted from `apps/site/src/web-app.ts`.

## Affected Files

- `apps/stoa/nsh.json`, `apps/stoa/src/components/RemoteScreenModal.tsx`, `apps/stoa/src/remote-screen.fixture.tsx`, `apps/stoa/src/remote-screen.test.ts`
- `apps/stoa/src/components/ModalHost.tsx`
- `apps/stoa/src/components/settings/AlertsCard.tsx`
- `apps/stoa/src/notice-duration.ts`, `apps/stoa/src/store/useAppStore.ts`, `apps/stoa/App.tsx`
- `apps/stoa/src/controllers/voice-controller.ts`, `apps/stoa/src/controllers/mobile-back-handler.ts`
- `apps/stoa/locales/en.json`, `apps/stoa/locales/zh-CN.json`
- `apps/stoa/src/platform.ts`, `apps/stoa/src/keychain.ts`, `apps/stoa/src/runtime-installer.ts`, `apps/stoa/src/inference/engine.ts`, `apps/stoa/src/voice.ts`, `apps/stoa/src/harness/tools/os-sandbox.ts`, `apps/stoa/src/harness/tools/sandbox.ts`, `apps/stoa/src/storage.ts`
- `apps/stoa/src/cli-stream-parsers.ts`, `apps/stoa/src/cli-backend.ts`
- `apps/site/src/web-views.ts`, `apps/site/src/web-app.ts`

## Verification

- `bun run verify:all` (all 12 suites: package/gateway/relay/site/app/script typechecks, unit/integration/E2E tests, eval, repository rules)
- `cd apps/site && bun run build`
