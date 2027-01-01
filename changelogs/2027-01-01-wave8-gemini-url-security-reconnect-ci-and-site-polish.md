# Wave 8 Audit: Gemini URL Fix, Security Hardening, Reconnect Stability, CI & Site Polish

**Date**: 2027-01-01

## Summary

Resolved all 19 findings (1 P0 + 10 P1 + 8 P2) from the Wave 8 full-monorepo audit:

### Inference & Security
1. **Google Gemini `/v1beta/openai` 404 fix (`packages/inference/src/client.ts`)**: Anchoring version-segment detection to `$` appended a bogus `/v1` after `/v1beta/openai`. Updated `API_VERSION_SEGMENT_RE` to match version segments followed by `/` or end-of-path, restoring Gemini chat & model listing on Desktop and Web.
2. **JSON-quoted secret redaction (`packages/core/src/secret-mask.ts`)**: Allowed optional closing quotes before `:` in `ENV_SECRET` and preserved matching value quotes so JSON payloads like `{"api_key": "..."}` are redacted while staying valid JSON.
3. **MCP OAuth loopback SSRF fix (`apps/stoa/src/mcp-oauth.ts`)**: Replaced `h.startsWith("127.")` with strict IPv4 loopback validation (`127.0.0.0/8`), blocking `127.attacker.example` HTTP downgrade and loopback SSRF.
4. **Windows trailing-dot/space sandbox bypass (`apps/stoa/src/harness/tools/sandbox.ts`)**: Stripped trailing Win32 ASCII dots/spaces and intermediate `:stream` ADS suffixes per path segment inside `foldPath()`, closing bypasses of `isSensitivePath()` and `runsLater()`.
5. **HITL `curl` exfiltration & `~`/`$HOME` sensitive-file detection (`apps/stoa/src/harness/hitl.ts`)**: Caught attached `-T<file>` uploads, `--url=` / `--doh-url=` / `--next` and `-flag=proto://` bypasses in `staysLocal()`, and expanded leading `~` / `$HOME` / `${HOME}` in `sensitiveFilesNamed()`.

### Mobile Reconnect, Gateway Relay, OTA & UI
6. **Relay socket swap, radio-wake grace, `paused` guards & response-body timeout (`apps/stoa/src/remote-client.ts`, `RemoteScreenModal.tsx`)**:
   - Bound each `pendingCommands` entry to its `WebSocket` and failed commands written to a superseded/closed socket immediately in `end(old)` (with a single automatic retry in `RemoteScreenModal` for `start`/`snapshot`), preventing 10s stalls on foreground wake.
   - Reduced failed-`spare` fallback wait from 10s (`PONG_TIMEOUT_MS`) to `900ms` (`RETURN_PONG_TIMEOUT_MS`).
   - Guarded async `connectNow()` and late `open` events against `paused === true`.
   - Replaced `requestRemote()` with `withRemoteResponse()` so timeout & external `AbortSignal` stay active through response body reading (`res.json()`).
7. **Desktop gateway relay race guards (`apps/gateway/src/relay.ts`)**: Guarded `open` and `message` listeners with `isGone || roomClosed || ws !== sock`, cleared `pingTimer` before reassigning, and added a sticky `roomClosed` state to prevent post-`4001` reconnect races.
8. **Mobile OTA persistence hook, `CommitPanel` input memoization, remote thread retry, LAN abort & landscape safe areas (`App.tsx`, `CommitPanel.tsx`, `lifecycle-controller.ts`, `phone-sync.ts`, `ota-updater.ts`, `locales/*.json`, `RemoteScreenModal.tsx`, `Sidebar.tsx`, `EngineDrawer.tsx`, `MobileRemoteHub.tsx`)**:
   - Registered `registerBeforeOtaRestart` on both mobile and desktop so mobile in-process restarts flush drafts/deletes first.
   - Memoized `CommitPanel`'s controlled `<Input>` value with `computed()` (40/40 `<Input>` components now NSH 0.12.0 compliant).
   - Marked `loadError: true` on failed `requestRemoteSession` so mobile shows Retry instead of an infinite skeleton.
   - Checked `ac.signal.aborted` after `fetchRemoteDesktopStatus` in LAN `poll()`, restored mobile-specific `ota.readyMobile` copy, and added landscape `safeArea().left/right` padding to full-screen mobile views.

### CI, Packaging, Runtime & Site
9. **CI & packaging reliability (`scripts/verify-all.ts`, `.github/workflows/build-all.yml`, `scripts/install.sh`, `scripts/package-dmg.sh`, `scripts/verify-quality.ts`, `apps/stoa/src/runtime-installer.ts`)**:
   - Raised `app tests` timeout in `verify-all.ts` to 15 min and serialized `nsh`-group checks (`app tests` / `app types`) to prevent Cargo lock contention and cold-cache OTA timeouts.
   - Removed 3 redundant parallel `bun install --frozen-lockfile` calls from `build-all.yml` `fast-checks`.
   - Added `--accept-package-agreements --accept-source-agreements --disable-interactivity` to Windows `winget` ffmpeg install and wrapped archive extraction in `try/finally` cleanup.
   - Guarded `install.sh` against Intel Macs (`uname -m == arm64`), validated source-build prerequisites, and polled `pgrep -x Stoa` on quit; fixed `package-dmg.sh` auto-signing, `ditto` copy, and DMG signing; tightened `verify-quality.ts` `<Each>` regex and bare Node builtin detection.
10. **Site `/download/` & `/` workbench polish (`apps/site/src/main.ts`, `apps/site/public/index.html`, `apps/site/scripts/build.ts`, `apps/site/src/web-app.ts`)**:
    - Dropped unused `Ysabeau Variable` preload on `/download/`, added SSR `<header>` to prevent CLS, fixed 375px header wrapping, detected iPadOS 13+ as iOS, restricted macOS `curl | bash` bar to macOS, aligned missing-asset CTA labels and `aria-pressed`/`aria-hidden`.
    - Fixed default-theme OS auto-switch icon sync and added safe storage fallbacks in `web-app.ts`.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Added regression tests in `packages/inference/src/inference.spec.ts`, `packages/core/src/core.spec.ts`, and `apps/stoa/src/audit-wave5-fixes.test.ts`
- Passed `bun run verify:all` (12/12 checks) and `apps/site` build
- Deployed updated `stoa.chaxus.com` via Wrangler and triggered OTA build publication
