# Full Deep-Audit Round 2: P0, P1 & P2 Production Fixes

Date: 2026-12-28

## Highlights

Resolved all P0 (7), P1 (29), and core P2 (14) production bugs uncovered across the 3-track deep audit (ACP/CLI/Harness/Sandbox, Relay/Gateway/TTS/MCP/Storage/OTA, Native UI/Mobile/Stoa Web) and live `agy acp --stdio` wire inspection.

### Track 1 — ACP v1, CLI Backends, Harness & OS Sandbox
- **ACP v1 protocol & persistent client pool** (`packages/core/src/protocol/acp.ts`, `apps/stoa/src/acp-client.ts`, `apps/stoa/src/cli-backend.ts`):
  - Fixed P0 silent history wipe when `session/load` fails or is unsupported by building prompt blocks lazily via `buildPromptBlocks(resumed, caps)` after session negotiation.
  - Added image temp-file materialization fallback when an ACP server does not advertise `promptCapabilities.image`.
  - Deduplicated concurrent client creation (`creatingClients`) and `initialize()` (`initPromise`), serialized prompt turns via a per-client mutex, and closed wedged/idle clients cleanly on abort, idle timeout, or pre-output fallback.
  - Prevented CLI pipe fallback from re-executing a turn after ACP already produced tool/plan/permission side effects.
  - Mapped `reasoningEffort` to ACP `thought_level` config options (`matchAcpThoughtLevelOption`), matched `"auto"`/`"yolo"` modes, preferred `update.name` over `update.title`, wired live `permissionMode` getters, enforced `assessToolRisk` even in `auto` mode, and shut down ACP children on app quit / desktop bridge cleanup.
  - Stopped buffering non-JSON stdout banner lines as assistant deltas in CLI pipe mode; guarded `agy --effort` against `"none"`.
- **OS Sandbox & Tool Loop** (`apps/stoa/src/harness/tools/os-sandbox.ts`, `tool-loop.ts`, `executor.ts`, `schema.ts`, `sandbox.ts`, `agent-runner.ts`, `turn-controller.ts`):
  - Re-emitted `(deny file-write* ...)` rules for `~/.ssh`, `~/.aws`, `~/.gnupg`, and `dataDir` *after* Seatbelt `workspace-write` allows so `$HOME` workspaces cannot write to sensitive directories.
  - Blocked `isSensitiveReadTool` in `readonly` mode; moved `callExtraMcpTool` inside `try` and gated by `isExternalTool`; fixed `hasDestructiveName` gating in `schema.ts`.
  - Fixed `glob_files`/`search_workspace` outside-workspace & macOS `/tmp` symlink checks, wrapped `read_chrome_tab` fetches in `withToolTimeout`, and made `isSpillFile` case-insensitive on Windows.
  - Fixed abort races in `agent-runner.ts` (`requestAskUser`, `connectChromeMcp`, `requestWebSetup`, `onSuggestedLocalModel`) and `turn-controller.ts` (local `abort.signal`), tracked `invalidatedCliSessions`, preserved ACP plans on finalization, and persisted explicit `ToolCallRecord.status`.

### Track 2 — Relay, Local Gateway, Voice TTS/STT, MCP, Storage & OTA
- **Neural TTS & Voice STT** (`apps/stoa/src/voice-tts.ts`, `voice.ts`):
  - Fixed P0 Bun `WebSocket` binary frame handling (`ws.binaryType = "arraybuffer"` + `Buffer`/`ArrayBuffer`/`Blob` normalization + `try/catch`), skipped incompatible Node WHATWG WebSocket `{ headers }` runtime, and tracked in-flight synthesis subprocesses in `stopSpeaking()` / `isSpeaking()`.
  - Memoized `stopPromise` per recording handle and probed real Windows DirectShow audio devices before falling back to `Microphone`.
- **Cloudflare Relay & Local Gateway** (`apps/relay/src/index.ts`, `apps/gateway/src/*`, `apps/stoa/src/gateway.ts`, `remote-client.ts`):
  - Enforced persisted `revokedClientIds` on mobile `GET /stoa/v1/status` (`403 revoked`) and preloaded revoked IDs on desktop reconnect.
  - Fixed Anthropic `/v1/messages` `stop_reason: "tool_use"`, `tool_choice`/`stop_sequences`/`top_p` translation, local model preservation, and aborted-client error handling.
  - Hardened `readBody` (pause on 413 + abort/close rejection), `isAllowedHost` IPv6 port validation, `pipeBody` backpressure (`drain`), MCP `ping`/`notifications/*`/HTTP-200 JSON-RPC errors, LAN-only `/stoa/v1/*` gating, and relay screen-frame `.catch()` recovery.
  - Allowed stale `screen_off`/`stream_paused` frames and surfaced clear clock-skew errors in `openRemoteFrame`.
- **MCP, Storage, Keychain, Windows & OTA** (`apps/stoa/src/mcp*.ts`, `storage*.ts`, `platform.ts`, `keychain.ts`, `ota-updater.ts`):
  - Added loopback refresh support in `mcp-credentials.ts`, RFC 8414/9728 path-insertion discovery in `mcp-oauth.ts`, incremental SSE `getReader()` + discarded body cancellation in `mcp.ts`, and monotonic `chromeConnectGen` guards in `mcp-stdio.ts`.
  - Fixed Windows path normalization in `deleteLocalModelFile`/`safeTmpDir`, included MCP Keychain slots in `clearAllStoredCredentials`, wrote externalized `.b64` attachments atomically with content hashes, upgraded `windowsLauncher` to PowerShell single-quoted literals (supporting spaces in user profile paths), hardened Keychain atomic writes/delete checks/concurrency cap, and registered a pre-restart flush/shutdown hook in `ota-updater.ts`.

### Track 3 — Native Desktop/Mobile UI & Stoa Web
- **Native UI & Mobile** (`Composer.tsx`, `useAppStore.ts`, `App.tsx`, `CliBackendsCard.tsx`, `TurnView.tsx`, `TurnProcessView.tsx`, `RunningSteps.tsx`, `MessageList.tsx`, `ToolActivityTimeline.tsx`, `RemoteScreenModal.tsx`, `ModalHost.tsx`, `CompareModal.tsx`, `NetworkTab.tsx`, `SettingsHost.tsx`, `ComposerPopovers.tsx`, `ActionMenu.tsx`):
  - Fixed P0 multiline composer arrow-key hijacking by gating `keymap.bind("up"/"down")` on empty/active-recall state.
  - Surfaced `<AskSheet>` above covering mobile drawers/sheets via `store.overlayActive`, aligned Android `BackHandler` strictly with `Z_LAYER`, and wrapped mobile `ActionMenu` in `<Scroll class="max-h-72">`.
  - Null-guarded `CliBackendsCard` and added `+ ACP` adapter install-command copy pill; rendered settled ACP/agent plans in `TurnProcessView`; fixed `MessageList` plan keys & streaming indicator; prioritized human-readable args and explicit `status` in `ToolActivityTimeline`/`RunningSteps`.
  - Fixed `RemoteScreenModal` 2× dynamic zoom, `Z_LAYER.MODAL` stacking, and `pausedByHost` guard against re-waking idle Mac; filtered `cli://` out of Compare modal and wrapped `CompareModal` init reads in `untracked()`; gated Gateway token display on `gatewayRunning()`, flushed/cleared Keychain timers on drawer close/clear, colored cooling-down cloud providers amber, simplified mobile remote thinking toggle with rollback, and captured `threadId` before async `onInsertMention`.
- **Stoa Web** (`apps/site/src/web-app.ts`, `web-providers.ts`, `public/workbench.html`):
  - Enforced `http(s)://` scheme validation on custom Base URLs in both UI save and `streamWebCompletion`.
  - Capped image attachments at 4 MB & raster MIME types, rejected binary NUL-byte text files, cleared attachments on thread switch, preserved scroll position across re-renders, prevented premature save on session-key toggle and cross-tab settings overwrites while settings modal is open, changed starter chips to prefill+focus composer, and constrained `.welcome-wrap .model-popover` height.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Added regression tests covering ACP `thought_level`/`auto`/`name`, Relay revoked HTTP status, Seatbelt `$HOME` write-deny order, Windows PowerShell path-with-spaces launcher, and Stoa Web URL scheme validation
- Passed `bun run smoke:live` (real binaries & real macOS OS scripts) and full monorepo quality gates (`verify`, `typecheck:packages`, `typecheck:apps`, `test:packages`, `test:relay`, `apps/site` test+build, `eval:harness`, `bench:local --self-test`, `test:e2e`, `nsh check`, `nsh test`, `nsh build`)
