# Security, RAG Recall, Streaming/UI Reactivity & Relay Test Hardening

## Summary

Comprehensive codebase audit and optimization pass across security boundaries, runtime reliability, streaming/storage I/O performance, `nsh` fine-grained UI reactivity, and Cloudflare Relay test coverage.

## Highlights

### 1. Security & Sandbox Hardening
- **Windows TTS command-injection fix** (`src/voice-tts.ts`): Pass text to PowerShell via `env: { STOA_TTS_TEXT }` instead of interpolating into `-Command` (prevents Unicode smart-quote breakout).
- **MCP OAuth SSRF & timeout hardening** (`src/mcp-oauth.ts`, `src/gmail.ts`): Block RFC1918, link-local (`169.254.*`), unspecified (`0.0.0.0`/`::`), and private IPv6 hosts; validate every `redirect: "manual"` hop; enforce `AbortSignal.timeout(10_000)`; use `crypto.timingSafeEqual` + `Cache-Control: no-store` / `Referrer-Policy: no-referrer` on loopback callbacks.
- **Canonicalized macOS Seatbelt & unified sensitive paths** (`src/tools/sandbox.ts`, `src/tools/os-sandbox.ts`): Share `SENSITIVE_HOME_REL_PATHS` (including Arc, Brave, Edge, Firefox, Safari) and canonicalize `workspaceDir`, `homeDir`, and `dataDir` with `fs.realpath` + `/private` aliases.
- **Tool DoS & subprocess caps** (`src/tools/executor.ts`): Enforce 4 MB `fs.stat` cap in `read_text_file`, reject nested-quantifier ReDoS patterns + enforce 2.5s scan deadline in `search_workspace`, wire `onTimeout` kill hook + 256 KB cap on `read_clipboard` and 32 KB cap on `read_chrome_tab`.
- **Gateway & Relay payload bounds + private screenshots** (`src/gateway-script.ts`, `src/gateway.ts`, `relay/src/index.ts`): Enforce 64 KB mobile / 2 MB desktop payload caps, bound `sessionId`/`feedback`/`screen_frame`, store macOS screen captures in `0o700` `DATA_DIR/screen-tmp` with random filenames, hash raw JPEG buffers before base64 encoding, strip query strings from route matching, sync MCP server version to `0.1.5`, and emit `__stoa_ready` / `__stoa_error` + drain `stderr` to prevent `EADDRINUSE` false positives.

### 2. Runtime, CLI, MCP, RAG & Lifecycle Fixes
- **CJK RAG BM25 recall & embedding cache** (`src/rag.ts`): Switch CJK tokenizer to overlapping sliding bigrams (`i += 1`) so mid-phrase Chinese queries match accurately, and key `embeddingCache` with full-text FNV-1a hash + length.
- **CLI streaming & resume reliability** (`src/cli-backend.ts`): Guard `stdout`/`stderr` handlers with `if (settled) return;` to prevent post-abort timer re-arming, skip stateless `--resume` retry if partial deltas were already emitted, and use trimmed `cleanResume` across Claude/Codex/Gemini.
- **Streamable HTTP MCP** (`src/mcp.ts`, `src/mcp-stdio.ts`): Keep timeout active through `await res.text()`, send `notifications/initialized`, update client version to `0.1.5`, and sort `~/.nvm/versions/node` by numeric semver.
- **Turn & lifecycle controllers + Voice** (`src/controllers/turn-controller.ts`, `src/controllers/lifecycle-controller.ts`, `src/voice.ts`): Drain `queuedEntries` in `handleRegenerate`, preserve `deliverables`/`artifacts`/`modelName` on version switches, add cancellation/`inFlight`/unmount cleanup guards for lazy hydration, RSS polling, and `remotePushTimer`, download Whisper model via `.part` + atomic rename, and drain warm whisper-server pipes.

### 3. Streaming, Storage & UI Reactivity Performance
- **Unified `consumeSseStream`** (`src/client.ts`): Replace per-chunk `Promise`/`setTimeout`/`addEventListener` churn with a single reusable watchdog + `reader.cancel()` on error/abort, break immediately on OpenAI `chunk.error`, and check `signal.aborted` before retry backoff.
- **Agent turn & tool-loop overhead** (`src/agent-runner.ts`, `src/tool-loop.ts`): Add O(N) `!<` fast-path to `stripLeakedToolCalls` + pacer cache, eliminate duplicate `finally` `updateSession`, propagate abort/errors in web grounding & parallel tool batches, and throttle `run_shell` partial UI updates to 120ms.
- **Storage & GGUF I/O** (`src/storage.ts`, `src/storage-maintenance.ts`, `src/engine.ts`): Parallelize startup thread loading with `Promise.all`, add JSONL `appendFile` fast-path for append-only saves, scan `${dataDir}/models` once instead of 3×, and use parallel `withFileTypes: true` traversal in `discoverExternalGgufs`.
- **Fine-grained `nsh` reactivity** (`src/components/MarkdownBlocks.tsx`, `src/syntax.ts`, `src/components/MessageList.tsx`, `src/components/Sidebar.tsx`, `src/components/WorkspacePanel.tsx`, `src/components/settings/ModelsTab.tsx`, `src/components/settings/ConnectorsTab.tsx`, `App.tsx`): Memoize code-block parsing/highlighting with `computed()` + bounded 128-entry LRU in `syntax.ts`, hoist `dynamicMinHeight` & guard `onScroll` writes in `MessageList`, gate `artifactTokens`/`artifactPreviewHtml` on active tab/mode, memoize `activeCloudProviderId` & `ConnectorsTab` runtime, wrap multi-signal transitions in `batch()`, and remove unused imports.

### 4. Architecture, Modularization, i18n/a11y & Relay CI Gate
- Added `relay/tsconfig.json`, `relay/index.test.ts` (4 tests covering `/health`, edge `RELAY_SECRET`, payload size caps, and `webSocketError` disconnect cleanup, automatically executed by `nsh test` in CI), and added `relay/src/index.ts` syntax/zero-escape validation + `EMBEDDED_GATEWAY_SCRIPT` MCP version parity (`0.1.5`) into `scripts/verify-quality.ts`.
- Extracted `src/components/VoiceRecordingBar.tsx` from `Composer.tsx` and `src/components/workspace/ChangesTab.tsx` from `WorkspacePanel.tsx`; moved `slashSelectedIdx`/`mentionSelectedIdx` onto `ComposerPopoversProps`.
- Removed dead props (`WorkspacePanel.onAttachFile`, `MarkdownBlocks.onCopied`), migrated remaining hardcoded UI strings in `App.tsx` and `MarkdownBlocks.tsx` into `locales/{en,zh-CN}.json` (`a11y.*`), and added `accessibilityLabel`s on icon-only controls in `WorkspacePanel`, `ChangesTab`, and `VoiceRecordingBar`.

## Verification
- `bun scripts/verify-quality.ts`
- `bun test relay/index.test.ts`
- `bun scripts/test-gateway-e2e.ts`
- `nsh check`
- `nsh test`
- `nsh build`
