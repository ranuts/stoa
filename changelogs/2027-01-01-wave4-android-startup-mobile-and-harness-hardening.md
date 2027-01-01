# Wave 4: Android Startup Fix, Packaged Mobile Networking & Harness Hardening (`v0.1.7`)

Resolves the Android APK white-screen crash (`os.homedir()` throwing at module load time on Android), adds packaged Android/iOS local-network & APK-install permissions, and hardens mobile tools, web search routing, Windows path locking, undo state preservation, OTA signature verification, and Whisper/Gateway/ACP/RFB reliability.

## Highlights

- **Android White-Screen Crash & Cross-Platform `safeHomedir()` (`apps/stoa`, `@stoa/core`)**:
  - Verified on `Pixel_API_35` emulator that `nsh` on Android throws `Error: os.homedir(): no absolute native home directory is configured`, crashing `apps/stoa/src/harness/work-copy.ts` at module load time before `mount()` ran.
  - Added `safeHomedir()` in `apps/stoa/src/platform.ts`, routed all production `os.homedir()` calls through it (`work-copy.ts`, `terminal-sessions.ts`, `phone-limits.ts`, `sandbox.ts`, `hitl.ts`, `executor.ts`, `cli-backend.ts`, `runtime-installer.ts`, `keychain.ts`, `permissions.ts`, `mcp-stdio.ts`, `acp-client.ts`, `WorkspacePanel.tsx`, `engine-actions.ts`, `App.tsx`), and guarded `isInsideHome("", ...)` in `packages/core/src/work-copy.ts`.
  - Fixed invalid `os.platform() === "win32"` check in `cli-backend.ts` (NSH returns `"windows"`) and enforced `mode: 0o700` on CLI turn temp image directories.
- **Packaged Mobile Manifest, Native Locale & Mobile Runtime**:
  - Added `android.usesCleartextTraffic: true`, `android.permissions: ["android.permission.REQUEST_INSTALL_PACKAGES"]`, and `ios.infoPlist` (`NSLocalNetworkUsageDescription` + `NSAppTransportSecurity.NSAllowsLocalNetworking`) in `apps/stoa/nsh.json` so packaged Android/iOS builds support direct Wi-Fi LAN pairing and Android APK self-updates.
  - Trimmed unused `"push"` from `nsh-extra` features (retaining `["camera", "photos", "share", "speech"]`), removing the Android `foreign notification handler` logcat warning and unused iOS remote-notification background declaration while keeping `"photos"` pre-bundled for future OTA save-to-gallery support.
  - Updated `detectDefaultLocale()` in `apps/stoa/src/i18n.ts` to fall back to NSH's native `locale()` signal so Chinese Android/iOS phones default to Chinese.
  - Stripped desktop-only shell/FS tools in `selectToolsForTurn()` on `android`/`ios` and skipped desktop-only `WebSetupModal` on mobile.
  - Fixed `voice-controller.ts` to abort `SpeechSession` on 1200ms stop timeout (preventing leaked open mic) and preserve `SpeechEnd.text`.
  - Updated Android `BackHandler` to cancel active voice dictation, routed camera photos through `attachImages()`, added landscape `safeArea().left/right`, lifted `Sidebar` rename inputs above keyboard, eliminated double bottom keyboard padding between `BottomSheet` and `TerminalSessions`, added Clipboard fallback on `Share.show()` errors, and used `checkForUpdate()` in `ota-updater.ts` so "up to date" is not flashed when a shell update dialog appears.
- **Harness, Search, Storage, Gateway, ACP & OTA Hardening**:
  - Moved `isAnthropicEndpoint` / `cli://` handling in `rewriteSearchQuery()` after the local-workspace exclusion and `needsLiveSignals` gates (preventing unwanted proactive web search on local prompts).
  - Guarded `workCopies.removeCopiesOf(deleted)` with `!writesBlocked` in `storage.ts`.
  - Preserved mid-turn `undone: true` flags via `keepUndone()` in `tool-loop.ts` and `agent-runner.ts`.
  - Added unified `normalizeFsPath()` & `pathsOverlap()` across `turn-controller.ts`, `work-copy-actions.ts`, and `write-backups.ts` for Windows mixed-slash/drive-case safety.
  - Added 4 MB stat cap in `edit_file`, 2 MB stat cap in `hitl.ts` diff preview / `replaceAllScope`, balanced-paren ReDoS detection in `search_workspace`, `warmWhisperGen` race guard in `voice.ts`, `stopLocalGatewayAndWait()` in `gateway.ts`, synchronous `isClaimed` release after `modeChange` in `acp-client.ts`, `pkg.version` in ACP/Chrome MCP handshakes, `cleanup()` for `onStorageProblem`/`onThreadDeleted`, cached JSON snapshot string in `desktop-push.ts`, `this.bgra` return when `hasFullFrame` is true in `rfb-client.ts`, reconnect `notify_cancel` resend in `apps/gateway/src/relay.ts`, and fail-closed `latest.json.sig` verification in `scripts/publish-ota.ts`.
- **Release `v0.1.7` (build 25)**: bumped version parity across root `package.json`, `apps/stoa/package.json`, and `apps/stoa/nsh.json`.

## Verification

- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Confirmed Android APK launches cleanly with zero JS errors and full UI on `Pixel_API_35` emulator
- Confirmed `bun run verify:all` (12/12 checks passing)
