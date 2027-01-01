# Wave 7 Audit: NSH 0.12.0 Controlled Inputs, Mobile OTA Restart, Vulkan Probe, and Windows PR Hardening

**Date**: 2027-01-01

## Summary

Resolved all remaining Wave 7 findings (6 P1 + 6 P2) discovered after upgrading Stoa to `nsh 0.12.0`:

### Security & Protocol
1. **macOS port-5900 listener PID spoofing (`apps/gateway/src/screen.ts`)**: `parseMacPort5900Listeners` now scans all trailing columns (`cols[10..]`) and keeps the **last** `/:(\d+)$/` token instead of stopping at the first match, closing the bypass where a local process named `launchd:1 helper` could spoof PID `1`.
2. **Gateway PIN redeem lockout code (`apps/gateway/src/pin.ts`)**: Included `code: "locked"` on both redeem-phase `403` responses so clients consistently recognize lockout states.
3. **Relay `rate_limited` attribution & LAN screen frame dedup (`apps/stoa/src/remote-client.ts`, `apps/stoa/src/components/RemoteScreenModal.tsx`)**:
   - `rate_limited` errors now fail only the most recently queued pending command instead of aborting earlier forwarded commands.
   - `openRemoteFrame()` now preserves `hash` and `unchanged` on LAN responses, re-enabling hash-based static-frame deduplication.
   - `RemoteScreenModal` now tracks `lastLanActivityAt` (reset on user input and changed frames) and handles host-pause recovery cleanly on LAN.

### NSH 0.12.0 Adoption & UI Polish
4. **Memoized controlled `<Input>` values (`useAppStore.ts`, `ModelsTab.tsx`, `LineComment.tsx`, `ApprovalCard.tsx`)**: Wrapped derived string getters with `computed()` so unrelated signal updates do not reset active native inputs or IME composition under NSH 0.12.0.
5. **In-process mobile OTA restart (`apps/stoa/src/ota-updater.ts`, `Sidebar.tsx`, `EngineDrawer.tsx`)**: Enabled direct `restartToPackage()` on iOS and Android under NSH 0.12.0 (falling back cleanly to `ota.reopenToApply` only on `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`) and aligned mobile OTA pills to `ota.restartPill`.
6. **Desktop smooth wheel scrolling (`apps/stoa/App.tsx`, `apps/stoa/src/QuickAsk.tsx`)**: Enabled `smoothWheel={true}` on desktop `<Window>` instances.

### Cross-Platform Runtime, Agent Harness & Packaging
7. **Packaged Vulkan GPU probe (`apps/stoa/src/runtime-installer.ts`)**: Replaced sandbox-blocked `fs.exists` checks on `System32/vulkan-1.dll` and `/dev/dri` with capability-allowed `where.exe vulkan-1.dll` (enabling both `windows-x64-vulkan` and `windows-arm64-vulkan`) and `/bin/sh -c "test -d /dev/dri"`.
8. **Windows PowerShell 5.1 argument quoting & `gh pr view` JSON parsing (`apps/stoa/src/harness/work-copy.ts`, `packages/core/src/commit.ts`)**: Replaced PowerShell `& program @(...)` with `.NET ProcessStartInfo` + Win32 `CommandLineToArgvW` quoting (`quoteWindowsArg` / `buildWindowsProcessScript`) to preserve empty args (`--body ""`), embedded quotes, and trailing backslashes; parsed `gh pr view --json url,state` directly in TypeScript without `--jq`.
9. **Multi-step tool-loop context overflow compaction (`apps/stoa/src/harness/agent-runner.ts`)**: Folded and cleared `docsMessage` and applied `applyLocalRagIfLong` during step `>= 2` context-overflow retries, matching step-1 recovery.
10. **Test hygiene, Linux CI test portability, macOS DMG signing, and docs (`provider-pool.ts`, `permissions.test.ts`, `scripts/package-dmg.sh`, `scripts/package-macos.sh`, `README*.md`, `AGENTS.md`)**: Attached `.catch()` to `Storage.removeItem` in `resetProviderPoolForTests()`, guarded macOS-only `checkSystemPermissions` assertions in `permissions.test.ts` on Linux/Windows CI, wired `--sign` / `STOA_SIGN_ID` propagation between `package-dmg.sh` and `package-macos.sh`, updated minimum NSH version references to `0.12.0`, and bumped release version to `v0.1.9` (build 27).

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Added regression tests in `apps/gateway/src/screen-and-state.test.ts` and `apps/stoa/src/audit-wave5-fixes.test.ts`
- Passed `bun run verify:all` (12/12 checks under `nsh 0.12.0`) and `apps/site` production build
