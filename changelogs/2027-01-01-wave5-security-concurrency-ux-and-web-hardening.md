# Wave 5: Security, Concurrency, Cross-Platform, Mobile UX & Web Workbench Hardening

Date: 2027-01-01

## Highlights

### P0 Fixes
1. **Markdown `file://` URIError Crash Guard** (`apps/stoa/src/components/MarkdownBlocks.tsx`)
   - Wrapped `decodeURIComponent(raw.slice(7))` in `parseWorkspaceFileLink()` with `try/catch` so raw `%` characters or partial streaming UTF-8 sequences never crash message rendering.
2. **RemoteScreen `<Dialog>` Layering & Inline Error Visibility** (`apps/stoa/src/components/RemoteScreenModal.tsx`, `apps/stoa/App.tsx`)
   - Added an inline notice banner inside `RemoteScreenModal`'s `<Dialog>` so input/network errors remain visible above the native modal layer.
   - Kept `<Dialog open={props.open()}>` mounted (gating heavy children on `props.open()`) so fade-out dismiss animations play cleanly, auto-closed `RemoteScreenModal` when higher-priority pairing/approval/question modals arrive, and moved `1×`/`Sync` into the bottom quick-key bar to relieve 360px header crowding.
3. **Web Workbench Responsive Sidebar `inert` Sync** (`apps/site/src/web-app.ts`)
   - Added a `matchMedia("(max-width: 820px)")` change listener to sync `.wb-sidebar` `inert` / `aria-hidden` and reset `mobileSidebarOpen` across desktop/mobile viewport transitions.

### P1 Security, Privacy & Cross-Platform Fixes
4. **Sensitive Credential Path Parity** (`apps/stoa/src/harness/tools/sandbox.ts`, `os-sandbox.ts`, `executor.ts`, `permissions.ts`)
   - Wired `hiddenCredentialPath()` into `isSensitivePath()` and expanded `SENSITIVE_SUBPATHS` to cover AI CLI credentials (`.claude/.credentials.json`, `.codex/auth.json`, `.gemini/oauth_creds.json`), keyrings, shell histories, and Linux/Windows browser profiles.
   - Folded macOS APFS case-insensitive workspace prefixes in Seatbelt deny regexes and `isInsideWorkspace` / `checkReadPathSecurity` / `isRealPathInsideWorkspace`, and restricted `permissions.ts` macOS TCC probes to `detectPlatform() === "macos"`.
5. **Outbound Web Search Secret Masking** (`apps/stoa/src/search-registry.ts`, `mcp-stdio.ts`, `web.ts`)
   - Enforced `maskSecretsForCloud()` at the entry of `executeUnifiedWebSearch()`, inside `searchInConnectedChrome()`, and across all `rewriteSearchQuery()` return/fallback paths.
6. **Hardened MCP `isMutatingTool()` Gating** (`apps/stoa/src/harness/tools/schema.ts`)
   - Evaluated `chrome__` and `gmail__` read-only allowlists before server-supplied MCP `annotations`, and expanded `CHANGING_START_RE` / `CHANGING_VERBS` with `run`, `exec`, `eval`, `evaluate`, `shell`, `bash`, `sql`, `invoke`, `trigger`, `navigate`, `open`, `share`, `grant`, `commit`, `checkout`, `install`, `start`, `stop`, `restart`, `spawn`, `download`, `import`, `export`, `close`, `sign`.
7. **Windows Commit & Workspace Path Parity** (`packages/core/src/commit.ts`, `packages/core/src/work-copy.ts`, `apps/stoa/src/components/WorkspacePanel.tsx`)
   - Normalized Windows backslashes and drive letters in `commit.ts` (`pathIn`) and used `core.hooksPath=NUL` on Windows roots.
   - Fixed `WorkspacePanel` `canGoUp()` / `goUp()` and filename extraction for Windows backslash paths; added empty-`homeDir` fail-closed guards in `work-copy.ts` and `safeHomedir() || "."` in `engine.ts`.

### P1 Concurrency, Lifecycle & Resource Leak Fixes
8. **Warm Whisper Server Retry Deadlock** (`apps/stoa/src/voice.ts`)
   - Wrapped the entire `ensureWarmWhisperServer` startup IIFE in `try/finally` so early failures (`!serverBin` or occupied port) clear `warmWhisperStarting` and `warmWhisperModelPath` instead of permanently caching `Promise<false>`.
9. **Turn, Voice, Undo, Gateway & Engine Races** (`turn-controller.ts`, `voice-controller.ts`, `write-backups.ts`, `reply-actions.ts`, `computer-requests.ts`, `gateway.ts`, `engine-actions.ts`, `lifecycle-controller.ts`, `acp-client.ts`, `desktop-push.ts`, `remote-client.ts`, `phone-sync.ts`, `ask-cover.ts`, `remote-bridge.ts`)
   - Settled work copies and avoided eager `ensureLocalModel()` / `rememberExplicit()` when a thread is deleted during `takeFolder()`.
   - Added `voiceStartInFlight`/`voiceStartCancelled` re-entrancy guards around mobile/desktop `Speech.available()`, cleared `mobileSpeech` before timeout abort, and routed sync `Speech.start()` errors to `notifyMobileSpeechError`.
   - Losslessly encoded `toolCallId` in backup filenames (fixing dotted IDs and ignoring `.DS_Store`), added concurrent undo locks in `write-backups.ts` and `reply-actions.ts`, and guarded per-file migration writes.
   - Added active-device/nonce guards on remote terminal/prompt requests, stop/supersede re-checks in `gateway.ts` and `engine-actions.ts`, teardown cleanups for `pairingRetry` / `remotePushTimer` / `connectChromeMcp` / `askAgainTimer`, `startingIds` guard on auto-unload, shutdown listeners in `withAcpClient`/`probeAcpServer`, and size bounds on `sessionsAhead`, `workActions`, `shownAskIds`, and `seenReports`.

### P1/P2 Mobile UX, A11y, Rendering Performance & Web Workbench Polish
10. **Native App UI/A11y/Perf** (`ModalHost.tsx`, `MarkdownBlocks.tsx`, `CompareModal.tsx`, `MessageList.tsx`, `ActionMenu.tsx`, `WorkspacePanel.tsx`, `EngineDrawer.tsx`, `MobileRemoteHub.tsx`, `Sidebar.tsx`, `locales/{en,zh-CN}.json`)
    - Eliminated nested `role="button"` in `NoticeCard`, widened mobile actionable toasts, extended actionable toast timeout to `>=7s`, and batched dismiss updates.
    - Memoized `MarkdownBlocks` table layout with `computed()` + isolated `TableCopyButton` so copy clicks never rebuild tables, validated external `<Link href>` schemes (`https:`/`http:`/`mailto:`), and enlarged mobile folded-code expand bars.
    - Throttled `CompareModal` dual-stream updates (~60ms) and removed fixed scroll heights on mobile; fixed `MessageList` exact-content LRU cache, `jumpTo` timer cleanup, and localized `metrics.failoverFrom`; scoped `ActionMenu` swipe-down pan gesture to its handle/header; added tablist/tab and `<Input>` accessibility props.
11. **Web Workbench Polish** (`apps/site/src/web-app.ts`, `web-views.ts`, `public/workbench.html`)
    - Fixed `captureReturnFocusSelector` (`data-select-thread`), guarded shortcuts & system theme change while modals are open, applied `inert` to background containers with full Tab focus trapping, switched streaming block cache to `WeakMap`, auto-collapsed `.thinking-box` when answer text begins, toggled `#model-popover` surgically in place, validated `data:image/` raster URIs before rendering `<img>`, and added mobile sidebar bottom safe-area + `>=44px` touch targets.

## Verification

- Added regression tests in `apps/stoa/src/audit-wave5-fixes.test.ts` and `apps/site/src/web-views.spec.ts`.
- `bun run verify:all` (all 12 suites)
- `cd apps/site && bun run build`
