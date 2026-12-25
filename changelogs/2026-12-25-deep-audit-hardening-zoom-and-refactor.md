# Full-Project Audit Fixes: Mobile Deep-Link Pairing, Windows CLI Allowlist, 2× Remote Screen Zoom & Modular Refactor

## Highlights
- **Mobile `stoa://pair` Deep-Link Support (`src/url-handler.ts`, `src/controllers/lifecycle-controller.ts`, `App.tsx`)**:
  - Extended `parseStoaUrl()` to extract `&name=` desktop hostnames and registered a mobile `UrlScheme.on("open")` listener in `registerAppLifecycle()` so tapping a `stoa://pair?...` link from WeChat/Notes/Safari pairs and saves the desktop automatically.
- **Windows Official CLI Capability Allowlist (`nsh.json`)**:
  - Added `where.exe`, `claude`, `claude.cmd`, `codex`, `codex.cmd`, `gemini`, and `gemini.cmd` to `capabilities.process.execute` so `cli://claude`, `cli://codex`, and `cli://gemini` work on packaged Windows builds without `ERR_ACCESS_DENIED`.
- **Remote Screen 1× / 2× Zoom & Unified i18n (`src/components/RemoteScreenModal.tsx`, `locales/*.json`)**:
  - Added a `1× / 2×` zoom toggle with 2D scrollable pan viewport in `RemoteScreenModal` for accurate tapping on small macOS UI targets, and migrated all inline `locale() === "zh"` strings for Remote Screen & Device Switcher into `locales/en.json` and `locales/zh-CN.json` (`remote.*`).
- **`App.tsx` Modular Decomposition & Unit Tests**:
  - Extracted `src/components/DeviceSwitcherSheet.tsx` and `src/components/SourcesDrawer.tsx` out of `App.tsx` (~160 lines removed from `App.tsx`).
  - Added `src/remote-client.test.ts` covering `parsePairingLink`, `formatDisplayRemoteHost` secret masking, `isRelayRoomUrl`, `parseStoaUrl` `pair` links, and gateway screen/caffeinate invariants (`52/52` tests).

## Affected Files
- `nsh.json`
- `src/url-handler.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/components/RemoteScreenModal.tsx`
- `src/components/DeviceSwitcherSheet.tsx`
- `src/components/SourcesDrawer.tsx`
- `src/remote-client.test.ts`
- `App.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 52/52 passed
