# 2027-01-02 — Wave 11: Regression Fixes, Sandbox & Backup Security, LAN Long-Polling, Web/Mobile UX & CI Hardening

## Summary

Resolved 20 audit findings spanning Wave 10 regressions, OS sandbox / HITL / backup / secret-masking security hardenings, gateway RFB / delta-sync / LAN long-polling performance, Web Workbench & Mobile UX/a11y polish, and packaging/CI reliability.

## Key Changes

### Wave 10 Regressions & Lifecycle Safety
- **KV-cache replay (`apps/stoa/src/harness/agent-runner.ts`)**: Read `sentTurnPrompts` from `fullHistory` instead of `history` (whose trailing entry was cleared to `""`), restoring exact per-turn system-reminder replay without mutating prior turns.
- **Mobile foreground reconnect race (`apps/stoa/src/controllers/turn-controller.ts`)**: Re-validate `store.remoteDesktop()` identity and re-read `liveTarget` from `store.sessions()` after the foreground reconnect grace wait before dispatching `sendToComputer`.
- **Clean in-process OTA shutdown (`apps/stoa/App.tsx`, `apps/stoa/src/gateway.ts`, `apps/stoa/src/inference/engine.ts`)**: Stop and await Local Gateway (`stopLocalGatewayAndWait`), managed `llama-server` (`stopManagedEngineAndWait`), warm Whisper, Chrome MCP, and stdio MCP registries before OTA reload, and recover the gateway if reload fails.
- **Engine auto-unload race (`apps/stoa/src/controllers/lifecycle-controller.ts`)**: Guard background and idle engine auto-unload against `store.busyModelId()` both before and after `saveKvSlot()`, and re-check `getLastActivityAt()` after saving KV state.
- **Provider cooldown unfreeze (`apps/stoa/src/inference/provider-pool.ts`)**: Schedule a coalesced timer for the earliest `cooldownUntil` expiry so `providerHealthVersion` bumps automatically once a provider recovers.
- **Lifecycle & abort hygiene (`apps/stoa/src/controllers/engine-actions.ts`, `apps/stoa/src/harness/tool-loop.ts`, `apps/stoa/src/controllers/work-copy-actions.ts`, `apps/stoa/src/controllers/session-actions.ts`)**: Cancel `gatewayRestarter` on unmount, check `ctx.abortSignal.aborted` immediately after `captureWriteBackup()`, and await in-flight work-copy merge/discard operations before deleting thread files.

### Security, Sandbox & Data Safety
- **Global Seatbelt `.git`/startup deny rules (`apps/stoa/src/harness/tools/os-sandbox.ts`)**: Emit case-insensitive global deny regexes (`^.*/...`) so `/tmp` or `/var/folders` staging cannot bypass workspace `.git/hooks` or startup-file protections via `rename(2)`.
- **HITL shell classification (`apps/stoa/src/harness/hitl.ts`)**: Reject proxy/config env overrides (`ALL_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `CURL_HOME`, `WGETRC`), `nc`/`ncat`/`netcat -x`/`-X`/`--proxy`, and `curl -K`/`wget --config` in `staysLocal()`/`SENDS_FILES_RE`; split pipelines in `sensitiveFilesNamed()` so `echo .env | xargs cat` is no longer exempted.
- **Write backups & undo atomicity (`apps/stoa/src/harness/write-backups.ts`)**: Validate sensitive paths, hidden startup targets, workspace containment, and `st.isFile()` in `captureWriteBackup()`; verify `lstat()` non-symlink regular file + canonical target before atomic temp-file + `rename` restore in `undoFileWrite()`; reduce in-memory diff cache cap to 16M chars with disk-backed eviction.
- **Regular-file enforcement (`apps/stoa/src/harness/tools/executor.ts`, `apps/stoa/src/harness/hitl.ts`)**: Reject FIFOs, sockets, and device nodes (`!st.isFile()`) across workspace walking, search, `read_text_file`, `edit_file`, and HITL diff previews.
- **Backup import, work-copy, attachment & relay URL hardening (`apps/stoa/src/storage-maintenance.ts`, `packages/core/src/work-copy.ts`, `apps/stoa/src/attachment-files.ts`, `apps/stoa/src/controllers/engine-actions.ts`, `apps/gateway/src/relay.ts`)**: Allowlist only portable fields in `sessionFromBackup()`, require direct single-segment children in `removeWorkCopy()`, enforce exact `attachmentOfFile()` match in `hydrateImages()`, and require `https://` for non-loopback custom relay URLs on both desktop and gateway.
- **Secret masking (`packages/core/src/secret-mask.ts`)**: Add Stripe live/test secret keys (`sk_live_`/`sk_test_`) and AWS STS temporary access keys (`ASIA*`).

### Gateway Sync, RFB & LAN Long-Polling
- **RFB socket safety & verification caching (`apps/gateway/src/rfb-client.ts`, `apps/gateway/src/screen.ts`)**: Throw `RfbError("unavailable")` on writes to a closed/disconnected RFB socket instead of silently dropping bytes or clamping to `(0, 0)`, and skip redundant `netstat`/`ps` port-5900 verification while an authenticated RFB socket is already connected.
- **Zero-allocation session delta diffing (`packages/core/src/protocol/session-parts.ts`)**: Replace 3-level nested `JSON.stringify` equality with single-pass bottom-up structural comparators.
- **LAN HTTP long-polling (`apps/gateway/src/desktop-state.ts`, `apps/gateway/src/phone-api.ts`, `apps/stoa/src/remote-client.ts`, `apps/stoa/src/controllers/phone-sync.ts`)**: Support `?wait=15000` on `GET /stoa/v1/status` with immediate wake on `setDesktopState()` and automatic legacy fallback for older desktops, cutting idle LAN polling wakeups by >90% while delivering push-grade latency.

### Web Workbench, Mobile UX & Accessibility
- **RemoteScreenModal (`apps/stoa/src/components/RemoteScreenModal.tsx`)**: Fix double-tap triple-click regression (rapid second tap sends a second single click so the OS synthesizes a native double-click), track `lastHeartbeatAt` across `unchanged` frames so static live screens don't falsely age, remove duplicate bottom zoom button, add `a11y.dismissKeyboard` & `accessibilityState` on Live/Send controls.
- **MessageList, PairComputerForm & EngineDrawer (`apps/stoa/src/components/MessageList.tsx`, `apps/stoa/src/components/PairComputerForm.tsx`, `apps/stoa/src/components/EngineDrawer.tsx`, `apps/stoa/locales/*.json`)**: Bind Escape while inline-editing, disable empty Save & Branch, preserve unread dot after generation finishes while scrolled up, guard unhydrated `attachment://` URLs with image a11y labels, validate 6-digit PIN inline with `role="alert"` and keyboard focus chaining, and show `ota.checking` in mobile Settings.
- **Web Workbench & Site Headers (`apps/site/src/web-app.ts`, `apps/site/public/workbench.html`, `apps/site/public/_headers`)**: Fix short-reply blank DOM regression and `.streaming` button class, sync `<details>` thinking boxes and all changed markdown blocks on finish, preserve cross-tab `keyStorage` in `save-general`, keep Settings focus on tab/provider switch, add `execCommand("copy")` fallback, reveal user message Copy button on focus/touch, and set `Cache-Control: no-cache` on HTML/JSON entry points.

### Packaging & CI
- **Scripts & Workflow (`scripts/package-macos.sh`, `scripts/package-windows.ps1`, `scripts/install.sh`, `.github/workflows/build-all.yml`)**: Inject `NSLocalNetworkUsageDescription` & `NSAppleEventsUsageDescription` on macOS, clean `.nsh/out` and match `Stoa.exe` explicitly on Windows, verify `cargo` and pass `--skip-tests` in `install.sh`, gate CI packaging jobs on `[fast-checks, verify]`, and add explicit `timeout-minutes` to every job.

## Verification
- `bun apps/gateway/build.ts`
- `bun run verify:all` (12/12 passing under `nsh 0.12.0`)
- `(cd apps/site && bun run build)`
- Deployed `stoa.chaxus.com` via Cloudflare Pages and published OTA build #32.
