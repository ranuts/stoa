# 2026-12-28 — Runtime Audit P0/P1 Fixes (OS Scripts, Remote Screen, agy CLI, Inference, UI & Web)

## Highlights

Comprehensive runtime defect pass resolving all P0 and P1 findings across the monorepo after Wave 1–3 generalization:

### 1. OS Scripts, Subprocesses & Windows/Unix Safety
- **PowerShell UTF-8 encoding**: Prepended `[Console]::InputEncoding`/`OutputEncoding` + `$OutputEncoding = [Text.Encoding]::UTF8` to Windows DPAPI Keychain (`apps/stoa/src/keychain.ts`), Windows native TTS (`apps/stoa/src/voice-tts.ts`), Windows Clipboard read (`apps/stoa/src/harness/tools/executor.ts`), and Windows GGUF 64 KB header reads (`apps/stoa/src/inference/engine.ts`).
- **Windows `openInSystemApp` injection/quoting fix**: Replaced unquoted `cmd.exe /c` and multi-arg `powershell.exe` calls with single-quoted PowerShell `Start-Process` via `buildWindowsOpenCommand` (`apps/stoa/src/platform.ts`).
- **Windows ARM64 detection & Job Object kills**: Switched `runtime-installer.ts` from blocked `process.env.PROCESSOR_ARCHITECTURE` to `process.arch`; simplified `killEngineProcess` (`engine.ts`) to `child.kill()`.
- **Unix `nsh.json` allowlist & `/usr/bin/env` wrapping**: Added `npx` Homebrew/usr paths and Linux helpers (`code`, `x-terminal-emulator`, `xdg-open`) to `apps/stoa/nsh.json`, and wrapped non-granted absolute engine paths (`fermion`, `mlx_lm.server`, home-dir `llama-server`) through `/usr/bin/env`.
- **Voice & OAuth reliability**: Fixed Edge Neural TTS `ws.onclose` early rejection (`voice-tts.ts`), switched macOS `ffmpeg` AVFoundation input to `:default` with graceful stdin `q\n` WAV RIFF flush (`voice.ts`), and caught `openBrowserUrl` rejections in `oauth-loopback.ts`.

### 2. Local Gateway & Remote Screen Reliability
- **Multi-monitor capture & click alignment**: Switched `apps/gateway/src/screen.ts` to `screencapture -R x,y,w,h` using exact `CGDisplayBounds`, anchored clicks to `lastCapturedDisplay` with `[x, x+w-1]` clamping, forced UTF-8 env on `pbcopy`/`pbpaste`, stopped clobbering image/file clipboards with empty strings, and switched `Cmd+V` / shortcut keys to virtual ANSI key codes (`key code`).
- **Stream lifecycle & coalescing**: Added `pendingForcedCapture` coalescing and `stream_paused` idle notification in `apps/gateway/src/relay.ts`; wired `remoteConnected` + `hostCapabilities` + serialized `screen_control` queue + 120s keepalive + exact viewport aspect-fit box into `RemoteScreenModal.tsx`.
- **Gateway failover & routing**: Fixed Anthropic failover check (`anthropic-api.ts`) to require at least one non-Anthropic failover target, and prevented `forceCloud` in `chat-api.ts` from silently falling back to `localTarget` when only Anthropic cloud is configured.

### 3. `agy` CLI, `@stoa/inference`, and Wave 2/3 Production Wiring
- **Antigravity (`agy`) CLI hardening**: Verified `--input-format text --output-format stream-json` stdin prompt delivery (eliminating `E2BIG` and Windows 8 KB `.cmd` limits), enforced `--mode plan` for both `readonly` and `ask` modes, tightened `parseAgyModelsOutput` to reject multi-word stderr/prose errors, parsed stdout only on exit code 0, and handled top-level `error` events (`apps/stoa/src/cli-backend.ts`).
- **Inference client & GGUF parser**: Preserved URL query strings (e.g. Azure `?api-version=...`) in `versionedApiBase`, `buildChatUrl`, `buildAnthropicMessagesUrl`, and `fetchProviderModels`; blocked tool execution on `repetition_loop`; added `reasoning_details` fallback in `readReasoning`; fixed `declinedIn` undefined-property check + Anthropic `max_tokens` ceiling auto-clamp; added nested-array recursion depth guard in `gguf-header.ts`.
- **Production wiring closure**: Wired `repetition_loop` user notice & truncation flags, `cachedLocalModels` & `hasReadyCloud` router hints, `buildUnifiedWebGroundingContext` + abort rethrow in `search-registry.ts`, `listBuiltinConnectors()` in `turn-controller.ts`, `readGgufHeaderFromFile` on GGUF import in `engine-actions.ts`, `loadBundledSkills()` in `skills-loader.ts` + `lifecycle-controller.ts`, and `configureDeclinedParamStore` persistence on both Desktop (`Storage`) and Web (`localStorage`).

### 4. Native UI Primitives & Stoa Web
- Stopped click-through on `Popover`, `WebSetupModal`, `PairLinkModal`, `CommandPalette`, `CompareModal`, and Shortcuts modal; added `focusable={false}` to non-interactive dialog/sheet/menu shells so Tab navigation skips containers.
- Elevated `Composer` stacking context conditionally while popovers are active, scoped mobile sheet `onPanEnd` swipe-to-dismiss strictly to grab-handle/header zones (`BottomSheet`, `RemoteModelSheet`, `SourcesDrawer`, `NotificationCenterModal`), aligned `shortcuts.ts` Esc precedence with `Z_LAYER`, replaced `CompareModal` hardcoded `zIndex: 90` with `Z_LAYER.MODAL`, wrapped `ModelsTab` tooltip string in `<Tooltip>`, and moved `ComposerPopovers` Enter handling to `onSubmit`.
- Added `.md-math-inline`/`.md-math-block` styles in `apps/site/public/workbench.html`, discarded unsaved Settings drafts on cancel, reset stale model IDs on OpenRouter OAuth return, guarded empty `settings.model` in model popover, and caught `navigator.clipboard?.writeText` rejections in `apps/site/src/web-app.ts`.

## Verification
- Rebuilt embedded gateway script via `bun apps/gateway/build.ts`.
- Passed `bun scripts/verify-quality.ts`, `bun run typecheck:packages`, `bun run typecheck:apps`, `bun run test:packages`, `bun run test:relay`, `apps/site` test + build, `bun run eval:harness`, `bun run bench:local --self-test`, `bun run test:e2e`, `bun run check`, `bun run test`, and `bun run build`.
