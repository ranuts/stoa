# 2027-01-02 — Wave 12 Daily Reliability & Stability Overhaul

## Highlights

- **Voice dictation & Composer keybind stability**:
  - Fixed invalid NSH keystroke `"return"` → `"enter"` in `Composer.tsx` voice recording `effect()` (preventing immediate crash and permanent `Escape` key hijack); guarded `focusNonce` against phantom mobile keyboard popups on empty↔active thread switches; added `Escape` dismissal for inline `@`/`/` menus so dismissing autocomplete never aborts an active reply; wired desktop `isCovered` so open popovers suppress background composer shortcuts.
  - Hardened `voice.ts` & `voice-controller.ts`: reset unhealthy/wedged warm `whisper-server` immediately on `/inference` failure or model mismatch, aligned cloud Whisper `curl` timeouts and error parsing, propagated early recorder exits (e.g. denied macOS mic permission) out of the recording UI immediately, captured desktop `recordingThreadId` at start, added `try/finally` around retry transcription, honored `sendImmediately` on desktop, and added `invalidateVoiceBinaryCache()` on runtime dependency install.
- **Packaged NSH Simulator & Dev-Ports execution + accurate coordinates + zero polling storm**:
  - Routed `simulator.ts` and `dev-ports.ts` binaries through `/usr/bin/env` (Unix) and `cmd.exe` (Windows) so existing packaged `Stoa.app` builds immediately work via OTA, and added `/usr/bin/xcrun`, `/usr/bin/sips`, `/usr/sbin/lsof`, `ss`, `netstat.exe`, `adb`, `emulator`, and `idb` to `apps/stoa/nsh.json`.
  - Fixed Android macOS coordinate scaling by measuring `rawPng` native dimensions (`nativeWidth`/`nativeHeight`) before `sips -Z 960` downscaling; unified iOS JXA window-name matching & Accessibility error reporting; replaced hardcoded `393×852` `idb` tap coordinates; eliminated live-polling subprocess storms by caching device lookups and keying `SimulatorTab`'s live `effect()` on primitive `activeBootedId`; added `AbortSignal` propagation, `simctl pbcopy` timeout, Android AVD early-exit checks, and exit-code checks across all simulator actions.
- **Anthropic tool images, text-only vision fallback, KV-safe tool selection & CLI/ACP reliability**:
  - Fixed `streamAnthropicChat` (`packages/inference/src/client.ts`) by passing `{ emitUserImageMessages: false }` to `roundsFor()` so `_toolImages` reach `buildAnthropicMessagesPayload` as native `tool_result` image blocks and trailing `role: "user"` supplements/guards are never dropped.
  - Added vision-rejection HTTP 400 recovery inside `agent-runner.ts`'s tool loop so text-only cloud/local models strip `_toolImages` and continue instead of crashing.
  - Moved `mcpTools` and `chromeMcpTools` inside `if (opts.toolsEnabled)` in `schema.ts`, tightened `SIMULATOR_HINT_RE`, and moved local simulator guidance to `buildDynamicTurnReminder` to keep `llama-server`'s static KV prefix invariant.
  - Updated `RepeatCallGuard` (`sandbox.ts`) to allow up to 4 consecutive stateful UI navigation calls (`sim__swipe`, `sim__press_button`, `sim__tap`) and added `AbortSignal` + deadline checks to `walkWorkspaceFiles` (`executor.ts`).
  - Hardened `acp-client.ts` & `cli-backend.ts`: fixed Codex ACP `"default"` mode crash on resume, prevented mid-turn `followMode` RPC timeouts from killing or freezing finished turns, isolated `session/load` timeout with `REPLAY_TIMEOUT_MS`, normalized empty ACP `cwd` to `safeHomedir()`, raised Claude probe stdout cap to 256 KB and auth probe timeouts to 8s, preserved multi-step `finalFallbackContent`, and bounded stderr idle-timer resets.
- **Gateway, Relay, LAN Sync, Remote Screen, DoctorCard & OTA fixes**:
  - Fixed `DoctorCard.tsx` infinite subprocess loop (`untracked(checking)` + `untracked(detectedCliAgents)` + unmount disposal guard).
  - Fixed `apps/gateway/src/relay.ts` backpressure hash freeze (only advance `lastScreenHash` after `send()` succeeds) and deferred `sendState` delta commits until after `send()` succeeds with pending-push coalescing.
  - Coalesced overlapping `captureScreenFrame` calls in `apps/gateway/src/screen.ts` so LAN post-tap frames are not dropped as empty `200 OK`.
  - Fixed LAN long-poll 15–34s offline hang (`phone-sync.ts`: disable `?wait=15000` while offline/recovering/foreground-probing and immediately re-probe on `remoteStateStale`), raised cellular Relay `RETURN_AWAY_PONG_TIMEOUT_MS` to 1200ms and promoted opened `spare` sockets immediately, and completed `requestId` deduplication for `approval`, `answer`, and retried `askComputer` writes.
  - Fixed `stopLocalGatewayAndWait` and `startLocalGateway` exit-listener ordering races, added `checkForPackage`/`downloadPackage` timeouts and failure state transitions in `ota-updater.ts`, and cleared stale peer/MCP signals on OTA teardown.
  - Polished UI: widened right dock to `w-96` with `shrink-0` header controls, cleared consumed `jumpToFile` and rendered file previews without a bound folder, auto-booted simulator from Dev Ports preview button, fixed foreground error bell badge & paired-mobile Thinking toggle during brief disconnects, and wired `perThread.all()` so background thread drafts/attachments persist to disk.

## Verification

- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Added regression tests in `packages/inference/src/inference.spec.ts` and `apps/stoa/src/simulator.test.ts`
- `bun run verify:all` (12/12 passing)
