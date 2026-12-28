# Second-Pass Audit Fixes (P1 + P2 + P3)

**Date**: 2026-12-28

## Highlights

Comprehensive hardening and polish pass across the native app (`apps/stoa`), embedded Local Gateway (`apps/gateway`), and Web Workbench (`apps/site`):

### Security, Keychain, Storage & Downloads (`apps/stoa`)
- **PowerShell & macOS Keychain hardening** (`src/keychain.ts`, `src/remote-client.ts`, `src/runtime-installer.ts`):
  - Escaped all 5 PowerShell single-quote codepoints (`'`, `\u2018`–`\u201B`) and NUL bytes in `escapePsSingle()` and `quotePsSingle()`, switched DPAPI & installer commands to `-LiteralPath`, and enforced UTF-8 byte length checks (`TextEncoder`) for macOS `security -i` 4000-byte limits.
  - Serialized saved remote device lists via ASCII-safe JSON (`toAsciiSafeJson`) and decoded hex-encoded macOS Keychain payloads (`decodeKeychainJsonPayload`) so non-ASCII desktop hostnames never break persistence.
  - Added `"ffmpeg.exe"`, `"whisper-cli.exe"`, and `"whisper-server.exe"` to `apps/stoa/nsh.json` allowlist, tightened `probeBinary` to require `code === 0`, and guarded `.part` cleanup on download rejection.
- **CLI Backends & Storage** (`src/cli-backend.ts`, `src/storage.ts`):
  - Normalized Windows drive-letter casing in `cliWorkingDir`, materialized per-turn images in a private temporary directory passed via `--add-dir` (cleaned in `finally`) instead of `/tmp`, passed `--approval-mode` (`plan`/`auto_edit`/`default`) to Gemini CLI, and prioritized `streamError` before `finalFallbackContent`.
  - Scoped image externalization/hydration to the active `dataDir`, cleared module save caches on `loadPersistedState()`, preserved `settings` when `index.json` has `threads: []`, and upgraded thread change detection from a 48-char tail slice to a full-string FNV-1a 32-bit hash.
- **Model Downloads, Voice, URLs, Skills, OTA & PIN Pairing** (`src/inference/model-file-download.ts`, `src/inference/engine.ts`, `src/voice.ts`, `src/url-handler.ts`, `src/skills-loader.ts`, `src/controllers/lifecycle-controller.ts`, `src/ota-updater.ts`, `src/pin-pairing.ts`):
  - Blocked `text/html` / untrusted off-HF redirects and added 4-byte `GGUF` magic-header validation without loading multi-GB weights into memory; hardened `repoFileName()` against `..` and `\` traversal.
  - Fixed `whisper-server` port-8178 hijack race by probing before spawn and binding `stopInternal` to the spawned child; added curl `--max-time` / `-fsS` and proper `@"..."` quoting; exported `invalidateVoiceProbeCache()`.
  - Stripped `#fragment`, tolerated `stoa:///pair?...`, and caught malformed `%` encodings per query param in `url-handler.ts`.
  - Anchored `SKILL.md` frontmatter regex, sanitized slash commands, rejected symlinks and files > 64 KB via `lstat`, and replaced stale `skill-user-*` entries on reload.
  - Held `otaState` at `"checking"` until `promptForUpdate()` settles, and wrapped PIN key decoding/derivation in `try/catch` returning `PinPairError("unreachable")`.

### Local Gateway Protocol & Screen Control (`apps/gateway`)
- **Single-writer MCP & PIN DoS hardening** (`apps/gateway/src/mcp.ts`, `pin.ts`, `commands.ts`):
  - Removed direct `index.json` writes in `addMemory` (delegating strictly through `tellHost` with collision-free random IDs), validated MCP `arguments` as plain objects, and returned `isError: true` on tool errors.
  - Rate-limited `openSession` (15/min/IP), capped `pub.length <= 256`, short-circuited locked PIN sessions, bound redemption to the session IP, swept stale IP buckets, and enforced string `sessionId` in `commands.ts`.
- **Screen Input Serialization & API Proxy Cleanup** (`apps/gateway/src/screen.ts`, `main.ts`, `chat-api.ts`, `anthropic-api.ts`):
  - Serialized screen input actions via `screenInputQueue`, validated `Number.isFinite` coordinates, saved/restored macOS clipboard around `type` paste with 4s `pbcopy` timeout, and swept leftover `screen-tmp/frame-*` files on startup.
  - Filtered `anthropic.com` out of OpenAI-only failover targets, guarded `max_tokens` with `Number.isFinite`, cancelled retryable upstream response bodies before retry, and sanitized `\r\n` from `X-Stoa-Model` headers.
  - Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`.

### Native Desktop & Mobile UI, Reactivity & i18n (`apps/stoa`)
- Guarded `routeTarget.set("local")` on key clear to desktop only and captured `activeProv` before mutating `cloudProviderUrls` in `SettingsHost.tsx`.
- Fixed `CompareModal` options on mobile (omitting local-only route) and desktop (using actual local model name instead of cloud `currentModelDisplay()`), plus localized route/TPS labels.
- Subscribed `ModelsTab` to `providerHealthVersion()` with 1s live cooldown tickers in `ModelsTab` & `FailoverChainCard`, human model names in download progress, and localized `labelZh` / Cloud fallbacks.
- Synced `ConnectorsTab` search key draft via `effect()` and hid `stdio` transport on mobile.
- Scoped `TaskPage` `requestInHeading` to the first turn, disabled `TurnView` hint actions while busy, added `accessibilityState={{ checked }}` on `ApprovalCard`, split `StorageCard` refresh vs clean busy states, guarded async repo races & localized fit labels in `HfHubSearchCard`, fixed dangling `" · "` & memoized lists/QR in `MobileRemoteHub` & `NetworkTab`, added Cancel to mobile add-computer form, enlarged mobile tap targets (`h-11` / `w-11`) in `Composer` & `RemoteScreenModal`, and localized remaining hardcoded English labels across `ToolActivityTimeline`, `WorkspacePanel`, `ComposerPopovers`, `ChangesTab`, and `locales/{en,zh-CN}.json`.

### Web Workbench UX, Markdown & SEO/GEO (`apps/site`)
- Updated command palette search & arrow navigation in `web-app.ts` to patch only `.cmd-list` DOM (preserving CJK IME composition & cursor), preserved unsaved Settings drafts across tab/provider switches, mounted `.wb-dock` on empty↔non-empty cross-tab transitions, fixed outside-click popover dismissal without detaching click targets, added `FileReader` error/abort guards + >300 KB toast, read copied code from `pre code`, added keyboard accessibility to sidebar threads and `<label for>` associations, localized ARIA labels, and made shortcut badges platform-aware (`⌘` / `Ctrl+`).
- Fixed `web-markdown.ts` to break paragraphs before Markdown tables, support `#####`/`######` headings, and drop duplicate `data-copy-code="..."` attributes.
- Fixed `<html lang="en">` on `/` SSR (`workbench.html`), removed unused `FAQPage` JSON-LD from `/` (kept on `/download`), removed duplicate-URL `hreflang` links on `/download`, and used `/favicon.svg` consistently on SSR `/`.

## Verification

- `bun apps/gateway/build.ts`
- `bun scripts/verify-quality.ts`
- `bun run typecheck:packages` & `bun run typecheck:apps`
- `bun run test:packages`, `bun run test:relay`, `(cd apps/site && bun run test && bun run build)`
- `bun run eval:harness`, `bun run bench:local -- --self-test`, `bun run test:e2e`
- `bun run check`, `bun run test`, `bun run build`
