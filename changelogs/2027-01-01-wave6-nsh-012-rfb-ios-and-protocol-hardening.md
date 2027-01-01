# Wave 6: Upgrade to NSH 0.12.0, RFB 5900 Hardening, iOS TCC Keys & Protocol Fixes (`v0.1.8`)

Date: 2027-01-01

## Highlights

### Tooling & Release (`v0.1.8` build 26 / NSH `0.12.0`)
1. **Upgrade NSH & `nsh-extra` to `0.12.0`**
   - Upgraded `NSH_VERSION` (`v0.12.0`), `MIN_NSH` (`0.12.0`), `nsh-extra` (`^0.12.0`), `apps/stoa/nsh.lock`, CI workflows (`.github/workflows/build-all.yml`, `.github/workflows/publish-ota.yml`), `scripts/install.sh`, `scripts/verify-all.ts`, `scripts/publish-ota.ts`, `package.json`, `apps/stoa/package.json`, and `AGENTS.md`.
   - Bumped version to `0.1.8` (`build: 26`) across all workspace manifests and rebuilt `apps/stoa/src/gateway-script.ts`.

### P0 Fixes
2. **macOS Port-5900 RFB Owner Verification Hardening** (`apps/gateway/src/screen.ts`)
   - Fixed `parseMacPort5900Listeners()` to scan columns starting at index 10 for `<process>:<pid>` tokens (handling macOS process names containing spaces, e.g., `My Helper:12345`), and fail closed (`pid = -1`) on any unparseable loopback/wildcard `.5900` `LISTEN` socket instead of skipping it.
3. **iOS `Info.plist` TCC Permission Descriptions** (`apps/stoa/nsh.json`)
   - Added `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`, `NSPhotoLibraryAddUsageDescription`, `NSMicrophoneUsageDescription`, and `NSSpeechRecognitionUsageDescription` to `ios.infoPlist` so camera capture and speech dictation work on iOS without TCC termination.

### P1 Security, Cross-Platform, Protocol & UI Fixes
4. **POSIX Colon Paths, Windows Extended Paths & PowerShell Escaping** (`apps/stoa/src/harness/tools/sandbox.ts`, `os-sandbox.ts`, `platform.ts`, `inference/model-file-download.ts`)
   - Scoped NTFS ADS colon-stripping in `normalizePosixPath()` strictly to Windows drive/device paths so POSIX filenames containing `:` (e.g., `prod:tls.pem`, ISO timestamps) are neither truncated nor able to bypass `isSensitivePath()`.
   - Stripped `\??\` NT object prefixes, treated leading `\` as absolute in `resolveToolPath()`, and normalized `fs.readlink()` targets before absoluteness checks in `resolveSymlinkTarget()` so Windows junctions (`\\?\C:\...`) cannot bypass `isRealPathInsideWorkspace()`.
   - Unified all remaining Windows PowerShell single-quote escapes (`validateUnchecked`, `freeDiskBytes`, `shellCommandIn`, `formatEnvCommand`, `buildWindowsOpenCommand`, `windowsLauncher`) onto `escapePsSingle()` (protecting Unicode curly single quotes `\u2018`–`\u201B`).
5. **MCP Conjunction & Tail-Verb Tool Gating** (`apps/stoa/src/harness/tools/schema.ts`)
   - Extended `hasCompoundMutatingVerb()` to catch conjunction-compound mutators (`read_and_write`, `get_and_exec`, `fetch_then_eval`, `query_or_update`) and unambiguous tail execution/mutation verbs (`exec`, `eval`, `write`, `sql`, `bash`, `shell`, `spawn`) even when annotated with `readOnlyHint: true`.
6. **LAN Delta Sync Header, Remote Screen Lifecycle & Mobile Battery Fixes** (`apps/gateway/src/desktop-state.ts`, `phone-api.ts`, `pin.ts`, `apps/stoa/src/remote-client.ts`, `pin-pairing.ts`, `components/RemoteScreenModal.tsx`, `controllers/desktop-push.ts`, `controllers/phone-sync.ts`)
   - Used `"-"` placeholder in `X-Stoa-Has` when `sessionsRev` is empty so HTTP header trimming never shifts positional fields left during LAN streaming delta sync.
   - Gated `RemoteScreenModal` streaming/polling on `lifecycle() === "active"`, wired `X-Stoa-Frame-Hash` into LAN `GET /stoa/v1/screen/frame` to skip redundant JPEG encoding/transfers on static desktops, added LAN idle auto-pause, and routed manual snapshot through `enqueueScreenControl`.
   - Handled Relay `rate_limited` messages immediately with HTTP 429 (`RemoteHttpError`), emitted explicit `code: "locked"` on PIN lockout 403s, skipped decrypting broadcast `screen_frame`s when no listener is active, removed unconsumed telemetry signals (`engineRssMb`, `providerHealthVersion`, `contextOccupancyLabel`) from `remoteSnapshotSources`, and paused LAN polling while backgrounded without a 3s wake timer.
7. **CompareModal Mobile Layout/Race, BackHandler & Touch Targets** (`CompareModal.tsx`, `mobile-back-handler.ts`, `TurnProcessView.tsx`, `ToolActivityTimeline.tsx`, `MemoryTab.tsx`, `WebSetupModal.tsx`, `DiffLines.tsx`, `apps/site/public/index.html`)
   - Restored mobile `CompareModal` flex height (`h-full` dialog + `min-h-0` wrappers) and added `abortCtrl` run-identity guards to prevent stale aborted streams from clobbering active runs.
   - Fixed `mobile-back-handler.ts` to check `store.compareModalPrompt() !== null` (closing `/compare` opened with empty prompt).
   - Enlarged mobile touch targets to `>=44px` on `TurnProcessView`, `ToolActivityTimeline`, `MemoryTab`, `WebSetupModal`, `DiffLines`, and `apps/site/public/index.html`.

### P2 Concurrency, Packaging & Polish
8. **Symmetric Undo Lock, OAuth Loopback, ACP Shutdown, Packaging & UI Timers** (`reply-actions.ts`, `oauth-loopback.ts`, `acp-client.ts`, `TaskPage.tsx`, `WorkspacePanel.tsx`, `SettingsHost.tsx`, `NetworkTab.tsx`, `ConnectorsTab.tsx`, `PermissionsCard.tsx`, `scripts/package-dmg.sh`, `scripts/package-macos.sh`, `apps/site/src/web-app.ts`)
   - Made `reply-actions.ts` undo locking symmetric between single-file and undo-all; made `oauth-loopback.ts` fail-closed on `!boundPort` and `GET`-only; awaited `userProgramEnv()` before checking `shutdownSignal().aborted` in `acp-client.ts`.
   - Routed `scripts/package-dmg.sh` through `scripts/package-macos.sh` when `.app` is absent and enabled `--options runtime` for non-ad-hoc Developer ID signing in `scripts/package-macos.sh`.
   - Cleaned up timers/races in `TaskPage.tsx`, `WorkspacePanel.tsx` (`previewSeq++` + root title), `SettingsHost.tsx`, `NetworkTab.tsx`, `ConnectorsTab.tsx`, `PermissionsCard.tsx`, and `apps/site/src/web-app.ts` (`clear-all` + closing `modelMenuOpen` on modal shortcuts).

## Verification

- Added regression tests in `apps/gateway/src/screen-and-state.test.ts` and `apps/stoa/src/audit-wave5-fixes.test.ts`.
- `bun apps/gateway/build.ts`
- `bun run verify:all` (all 12 suites under `nsh 0.12.0`)
- `cd apps/site && bun run build`
