# Wave 13 — Security, Reliability, Multi-Window, Simulator & UX Hardening

- **Date**: 2027-01-02
- **Scope**: `apps/stoa`, `apps/gateway`, `packages/core`, `packages/inference`, `scripts/stoa-cli.ts`

## Summary of Fixes

1. **Security & Sandbox Hardening**:
   - **ArtifactPreview / Artideck Bridge**: Replaced auto-submit with explicit native user confirmation (`Send`/`Dismiss`), added per-render nonce, `navigator.userActivation` check, 1.2s cooldown, 2000-char cap, `<head>` shim injection, and script-free SVG CSP; wired `onFeedback` into mobile `WorkSheet`.
   - **Command Injection & `core.fsmonitor` RCE**: Replaced raw `cmd.exe /c` in `git-summary.ts` and `simulator.ts` with `windowsPsExec` PowerShell single-quoted execution; added `--no-optional-locks`, `-c core.fsmonitor=false`, `-c core.hooksPath=...`, and `LC_ALL=C` to `git-summary.ts`; POSIX single-quoted `adb shell` arguments and strictly validated `bundleId`/`url`/`appPath` in `simulator.ts` and `scripts/stoa-cli.ts`; restricted `STOA_GATEWAY_URL` to loopback hosts.
   - **Tool Media Sentinel**: Added per-process random nonce, `lastIndexOf` splitting, and `isMediaCapableTool` allowlist so plain text/shell/web tools cannot spoof tool images or truncate output.
   - **Simulator HITL & JXA Focus**: Marked `sim__screenshot` and `sim__describe_ui` as `sensitiveRead: true`; escalated `sim__launch_app` and physical USB Android device control to `high` risk; fixed `SENDS_FILES_RE` `$VAR` bypass; added macOS JXA `frontmost()` polling and `AXRaise` fail-closed guards.
   - **WebPreviewTab & `nsh.json`**: Removed `allowOrigin` and `runtimeOrigin: true` (plus unused `adeck`), fixed IPv6 `[::1]` URL validation, blocked Stoa internal ports, narrowed `allowNavigation`, and enabled `incognito`.

2. **Correctness, Protocol, Multi-Window & Cross-Platform**:
   - **SecondaryChatWindow**: Scoped `TurnActions` (`onContinue`, `onQuote`, `onLookAtWork`, `onCommit`) to the secondary window's own session and `localDraft`, gated `ApprovalCard` on `onFocusChange`, handled deleted sessions cleanly, and pruned empty threads on close.
   - **Simulator & Multimodal Inference**: Fixed macOS downscaled preview-to-native pixel coordinate scaling (`scalePreviewPointToNative`), `captureSeq` device-switch races, `ffmpeg` non-macOS resize fallback, Android `rm -f` in `finally`, `bootSimulatorDevice` cleanup & `sys.boot_completed` check; normalized `image/jpg`/uppercase MIME, added array `withCacheMark` support, hardened `declinedIn` against unrelated 400s, pruned old `_toolImages` in RAM, and widened text-only fallback matching.
   - **Git `indexToken` & `commit.ts`**: Threaded `indexToken` end-to-end through `CommitRequest`, `CommitPanel`, `reply-actions.ts`, and `commit_work`; added `--no-optional-locks`, fail-closed `inspectIndexState`, `REVERT_HEAD` detection, unborn-HEAD rollback (`git rm --cached`), and Windows case-folded lock keys.
   - **Protocol Idempotency & State Version**: Cleared `pendingRequestIds` on report settlement / unpair with payload discriminators, checked `isNewerStateVersion` before mutating `held`, added `recordEpochTransition` retired-epoch protection, and moved `rememberRun` after freshness checks.
   - **Terminal, Sidebar, Voice, Doctor & Dev Ports**: Kept `TerminalTab` and visited `WebPreviewTab` mounted across tab switches, fixed `TerminalTab` async `userProgramEnv` race + 60ms output batching + OSC/`\r` stripping, added per-workspace "Show all" in `TaskSidebar`, fixed voice quiet-retry bypass + 1-tap `auto` cycle + desktop Speech live transcript, fixed `DoctorCard` locale deadlock + `unknown` permission reporting + `inspectRuntimeDependencies` dedup, fixed Linux `lsof` exit-127 fallback + Windows `TCPv6` + IPv6-only `http://[::1]:port` URLs.

3. **Performance, Liquid Glass 2.0 & Gateway Test Fix**:
   - Paused `StatusStrip` polling when backgrounded/tray-hidden, cached `listLocalDevPorts` (10s TTL + inflight dedup), gated `glassEffect` via `isGlassPlatform()`, tuned mobile glass sheet fills and Windows/Linux `titleBarInsets` fallbacks, clamped & persisted split-pane widths, pruned `artifacts-preview` temp files, and closed mobile popovers on sidebar swipe.
   - Extracted pure `apps/gateway/src/port5900.ts` so `apps/gateway` unit tests no longer pull in `host.ts`'s top-level stdin `await` and execute all 77 tests cleanly in `verify:all`.

## Verification
- `bun run verify:all` — **12/12 passed** (`verify-quality`: 13/13, `nsh check`: 0 errors, `nsh test --release`: 973/973, `test:gateway`: 77/77, `test:packages`: 84/84, `test:relay`: 17/17, `test:site`: 49/49, `test:e2e`, `eval:harness`).
