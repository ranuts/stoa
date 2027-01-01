# Wave 3: Concurrency, Protocol, Security & UI Hardening

Comprehensive follow-up audit pass resolving race conditions, protocol edge cases, security boundaries, and Web Workbench / mobile UI regressions across desktop, mobile, Local Gateway, Relay, and site packages.

## Highlights

- **Inference SSE & Secret Masking (`@stoa/inference`, `@stoa/core`)**:
  - Fixed `consumeSseStream()` so SSE idle-stall and stream errors reject cleanly instead of being swallowed by `reader.cancel()` as partial success; removed leaked `abort` listener on `fetchWithin()` error paths; bounded `readErrorBody()` with a 5s timeout and `reader.releaseLock()` cleanup; union-merged `declinedParams` across retries.
  - Replaced loose `val.startsWith("data:image/")` bypass in `secret-mask.ts` with a strict pure base64 image Data URI regex, replaced trailing `\b` with `(?![A-Za-z0-9_-])` on API key/JWT patterns so tokens ending in `-`/`_` are masked, and extended URI credential masking to `rediss?`, `amqps?`, `https?`, and `s?ftp`.
  - Guarded `textSince()` and `joinText()` against negative or non-integer character offsets.
- **Engine, ACP & Gateway Lifecycle (`apps/stoa`)**:
  - Incremented `launchGen` in `stopManagedEngine()`, added generation checks after `stopManagedEngineAndWait()` and `assertPortFree()`, moved `opts.onExit` inside `if (activeChild === child)` so old-child exits cannot clear `runningModelId`, added 5s timeouts to `getEngineRssMb()` subprocesses, and respected `isCancelled()` in `downloadFile()`.
  - Fixed `engine-actions.ts` `modelStartCancelled` races across `engineInstalled()` / `saveKvSlot()` / `startManagedEngine()`, preserved foreground elevation when joining a background warmup, and called `gatewayRestarter.ended(existingAuthToken)` on `rotatePairing()` failure.
  - Bounded `claimAcpClient()` (`MAX_POOL_PER_KEY = 8` + `!client.isAlive` guard), closed aborted pre-prompt ACP clients in `runPromptTurnSerial()`, preserved claimed clients in `armIdleClose()`, prioritized `refusedMode` with cancel grace timer in `followMode`, and moved `new AcpClient` inside `try` in `probeAcpServer()`.
  - Added `gatewayGen` guard across `spawnJsRuntime()`, ignored stale child stdout events, added `redirect: "manual"` to `retireRelayRoom()`, and forwarded `answer.sessionId` and `load_work.actionsOnly`.
- **Gateway, RFB, MCP, OAuth, Gmail, TTS & Relay Hardening**:
  - Capped `/pair-pin` body at 4 KiB (`readBody` / `readJsonObject` `maxBytes`), moved global lockout & IP rate-limit checks before reading body, and closed oversized 413 connections.
  - Added `redirect: "manual"` to `explainRelayFailure()`, coerced non-object Anthropic `tool_use.input` to `{}`, bounded RFB `reasonLen`/`nameLen`/`ServerCutText`/`inflateZlib` overflow, prevented 0-byte BMP writes when no initial frame arrived, made `dy === 0` scroll a no-op, and passed `cmd.x`/`cmd.y` to RFB scroll.
  - Fixed MCP SSE CRLF split across chunk boundaries, capped MCP SSE/JSON responses at 8 MiB, coalesced concurrent 404 re-inits, validated `Host` + `GET` in the ephemeral OAuth loopback server, and cancelled 3xx bodies / downgraded POST on 301/302/303 in `fetchSafeOAuth()`.
  - Added `gmailSessionGen` + `refusedToken` dedup + HTTPS origin validation in `gmail.ts`; added `--` before `spd-say` text, generation checks in `synthesizeNeuralChunk()`, and ephemeral `/tmp/stoa-voice-*` cleanup in `voice-tts.ts`; created `scripts/` with `0o700` and atomic temp+rename in `platform.ts`; awaited `ensureRevokedLoaded()` in `apps/relay` `handleSocketDisconnect()`.
- **Scheduler, Turn Controller, Remote Client, OTA & UI/Site**:
  - Protected interactive user chats inside scheduled task threads via `isUnattendedScheduledRun()`, included `store.webSetups()`, and added a 15m hard cap (`SCHEDULED_SINGLE_PROMPT_TIMEOUT_MS`) for single unattended runs.
  - Cancelled `startingRuns` on queued removal / load failure / deleted thread, caught `handleRegenerate()` errors and re-resolved assistant message index by ID, and drained locally if unpaired during `startWaiting()`.
  - Fixed `remote-client.ts` `expectAnswer` timer clearing, `openSpare()` null fallback, `try/catch` on `ws.close()`, `redirect: "manual"` in `requestRemote()`, and `toldRun` latching only on success or explicit 400; prevented ghost approval/question restoration in `phone-sync.ts`; cleared `restartFailedHook` and added `restarting` re-entrancy guard in `ota-updater.ts`.
  - Fixed Web Workbench P0s (`save-general` `#set-thinking`, `save-cloud` `providerModels`, escaped `thread.id`/`a.id`, mobile text-only download link pill, `index.html` `:focus-visible`, hidden sidebar `inert`/`aria-hidden`, `Escape` closing mobile drawer, cumulative 6-file cap, empty bubble omission, `isValidHttpUrl` check, Command Palette → Settings focus return, mobile 44px touch targets & toast width).
  - Hardened `RemoteScreenModal` password-mode clearing & quick-key/input `accessibilityLabel`, disabled mobile `autoFocus` in `ComposerPopovers`, forwarded `protocol` + mobile sizing in `CompareModal`/`ModalHost`, trimmed unused `/usr/bin/mdls` and `espeak-ng` from `apps/stoa/nsh.json`, and removed dead `computeTableColumnWidths`.

## Verification

- `bun apps/gateway/build.ts`
- `bun run verify:all` (all 12 verification suites passing)
- `(cd apps/site && bun run build)`
