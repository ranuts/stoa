# Wave 9: Sandbox, Inference, Gateway, UI, and Web Storage Hardening

## Highlights

### Security & Sandbox Hardening
- **macOS Seatbelt `.git/worktrees/*` coverage** (`apps/stoa/src/harness/tools/os-sandbox.ts`): Extended the case-insensitive Git write-deny regex to cover `.git/worktrees/*/(hooks|config|commondir)` alongside `.git/modules/*`, closing linked-worktree hook/config escape paths.
- **Linux `bwrap` overlapping home-startup protection** (`apps/stoa/src/harness/tools/os-sandbox.ts`): Added `selectBwrapReadonlyPaths()` so `HOME_STARTUP_PATHS` (e.g. `~/.config/git`, `~/.config/fish`) are re-bound read-only whenever the workspace overlaps them (such as `~/.config`), not only when `workspace === $HOME`.
- **Symlink-safe storage maintenance** (`apps/stoa/src/storage-maintenance.ts`): Switched recursive size scanning, tree deletion, and startup cleanup from `fs.stat` to `fs.lstat` so symlinks are unlinked directly and never followed into targets outside Stoa's data directory.
- **Signed block & base64 preservation in secret masking** (`packages/core/src/secret-mask.ts`): Updated `maskSecretsInPayload()` to leave Anthropic signed `thinking`/`redacted_thinking`, OpenRouter `reasoning.encrypted`, `{ type: "base64", data }` attachments, and `extra_content`/`signature` keys intact while continuing to mask cleartext messages and tool outputs.

### Inference, Gateway, Harness & Voice Reliability
- **OpenAI SSE `tool_calls` accumulation** (`packages/inference/src/client.ts`): Keyed accumulated tool calls by explicit `id` (preserving emission order and slot mappings) so parallel calls emitting `index: 0` stay distinct, indexless continuations append to the latest call, and providers repeating full `function.name` per chunk no longer concatenate duplicate names.
- **Anthropic `enableThinking: false` gating** (`packages/inference/src/client.ts`): Gated Anthropic `thinking` and `output_config` payloads on `params.enableThinking && explicitEffort !== "none"` so turning thinking off actually disables thinking even when a prior effort preset remains stored.
- **Router OOM fit guard & URL boundary detection** (`packages/inference/src/router.ts`, `packages/inference/src/cloud-presets.ts`): Filtered `fits !== false` before selecting local models across all route tiers (`chat`, `vision`, `hard`, `long`), and required URL delimiter boundaries (`/` or `?`) in `detectCloudProvider()` custom overrides.
- **Finalized thread protection, shell timeout & Chrome MCP serialization** (`apps/stoa/src/storage.ts`, `apps/stoa/src/harness/tools/executor.ts`, `apps/stoa/src/mcp-stdio.ts`, `apps/stoa/src/controllers/turn-controller.ts`): Prevented stale `.live.json` sidecars from overwriting finalized `.jsonl` replies, cleared shell timers on abort, serialized `searchInConnectedChrome` with exact URL matching and awaited `close_page`, and guarded run-request cleanup & composer restoration against races.
- **Gateway half-open relay teardown & RFB memory release** (`apps/gateway/src/relay.ts`, `apps/gateway/src/rfb-client.ts`): Caught `sock.send("ping")` errors and triggered immediate `onDisconnect(1006)` on send failure or pong timeout, and released the RFB BGRA framebuffer on `disconnect()`.
- **Cloud STT query-string preservation & TTS recovery** (`apps/stoa/src/voice.ts`, `apps/stoa/src/voice-tts.ts`): Appended STT paths via `new URL(base)` pathname manipulation so query strings (`?api-version=...`) remain intact, and handled `!continued` TTS chunks by falling back to OS TTS on chunk 0 or resetting `speakingActive` / invoking `onEnd` on later chunks.

### Mobile Remote Client, UI & Web Workbench Hardening
- **Mobile remote client robustness** (`apps/stoa/src/remote-client.ts`): Cleared `spare` before calling `end(staleSpare)` in `pause()`/`check()`, avoided double-reading `res.json()` on non-matching `409` responses, and mapped body-read aborts/timeouts inside `withRemoteResponse()` to localized `UnconfirmedError`/`Error`.
- **Keyboard shortcuts, device switching & stale async races** (`apps/stoa/src/components/Composer.tsx`, `apps/stoa/src/components/EngineDrawer.tsx`, `apps/stoa/src/controllers/remote-bridge.ts`, `apps/stoa/src/controllers/newest-result.ts`, `apps/stoa/src/components/settings/ModelsTab.tsx`, `apps/stoa/src/components/settings/HfHubSearchCard.tsx`): Guarded Composer & EngineDrawer global keymaps on focus/cover/desktop state and `untracked()` index clamps, reset all remote desktop signals in `leaveComputer()`, cleared `givenUp` on reconnect in `createNewestResult()`, and added monotonic sequence guards to `ModelsTab` model fetching and `HfHubSearchCard` searches.
- **Web Workbench strict-storage safety** (`apps/site/src/web-providers.ts`, `apps/site/src/web-app.ts`): Guarded top-level `localStorage` and OAuth `sessionStorage` access with `try/catch`, routed all remaining `web-app.ts` storage calls through `safeLocal`/`safeSession`, and surfaced `startOpenRouterOAuth()` errors via toast.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Added regression tests in `packages/inference/src/inference.spec.ts`, `packages/core/src/core.spec.ts`, and `apps/stoa/src/audit-wave5-fixes.test.ts`
- Verified `bun run verify:all` (12/12 suites passing) and `cd apps/site && bun run build`
- Deployed `stoa.chaxus.com` and published OTA build #29
