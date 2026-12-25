# 2026-12-25 — Full-Project Audit Hardening: Security, Gateway/Relay, Persistence & Reactivity

## Highlights

Comprehensive P0 / P1 / P2 hardening pass across security boundaries, CLI & Gateway runtimes, 5G WebSocket relay reliability, settings persistence, `nsh` fine-grained reactivity, and CI/cross-platform gates:

### P0 — Security Invariants & Core Path Fixes
1. **Multi-MCP `readonly` & HITL Gate Closure (`src/tools/schema.ts`)**: Fixed `isMutatingTool()` to match `mcp_${sid}__${name}` registry tools (in addition to `mcp__`), preventing Multi-MCP mutating tools from bypassing `readonly` filtering and `ask`-mode HITL approval.
2. **Complete Outbound Cloud Secret Masking (`src/cli-backend.ts`, `src/client.ts`, `src/gateway.ts`, `src/web.ts`)**:
   - Applied `maskSecretsForCloud` to all history turns and `systemPrompt` before spawning cloud-backed official CLIs.
   - Masked secrets inside `tool_calls[].function.arguments` (OpenAI) and `tool_use.input` (Anthropic) in `src/client.ts`.
   - Added inline outbound secret redaction (`maskOutboundPayload`) in `src/gateway.ts` for all Cloud-routed requests, and masked `rewriteSearchQuery()` in `src/web.ts` (while skipping `cli://` URLs).
3. **Filesystem Symlink & Windows Path Hardening (`src/tools/executor.ts`, `src/tools/sandbox.ts`, `src/hitl.ts`)**:
   - Enforced `resolveSymlinkTarget`, `isSensitivePath`, and `isRealPathInsideWorkspace` on `baseDir` in both `glob_files` and `search_workspace`.
   - Normalized Windows drive paths (`\` -> `/`, `..` traversal collapse) in `normalizePosixPath()` / `resolveToolPath()`.
   - Guarded `buildWriteFileDiffPreview()` against reading sensitive symlink targets prior to user approval.
   - Deleted deprecated insecure `scripts/stoa-gateway.mjs` (wildcard CORS, no auth).
4. **Keyless CLI & Local Gateway Continuity (`src/cloud-presets.ts`, `src/controllers/lifecycle-controller.ts`, `src/agent-runner.ts`, `App.tsx`, `ModelsTab.tsx`, `ComposerPopovers.tsx`)**:
   - Introduced shared `isCloudConfigReady()` so `cli://` and `local-gateway` routes persist across restarts, work with Auto-Route, show green ready indicators, and activate directly from model pills without requiring an API key.
   - Guarded `CLOUD_HTTP_READY` in `src/gateway.ts` to exclude `cli://` from HTTP `fetch()` (preventing 502 errors).
5. **Gateway `/v1/messages` Streaming `tool_use` & Orphan Process Prevention (`src/gateway.ts`)**:
   - Implemented full OpenAI SSE `delta.tool_calls` → Anthropic SSE `content_block_start (tool_use)` + `input_json_delta` + `content_block_stop` translation.
   - Added `rl.on("close", () => process.exit(0))` and signal handlers so unexpected desktop exit never leaks orphan Gateway or `caffeinate` processes; cleared `activeRelaySecret` on child exit.

### P1 — Stability, WebSocket Reliability & `nsh` Reactivity
6. **WebSocket Pong Watchdog & Relay Deduplication (`src/gateway.ts`, `src/remote-client.ts`, `relay/src/index.ts`)**:
   - Added 10s `pongTimer` watchdogs on both Desktop and Mobile WebSocket clients (plus `reconnectTimer` guard) so half-open sockets after sleep/wake or Wi-Fi↔5G handoff recover immediately.
   - Closed superseded `"desktop"` sockets in `StoaRoom` to prevent duplicate command execution, and fixed `webSocketError` double-close handling.
   - Wired `AbortController` to `req.on("close")` on all Gateway upstream fetches and guarded error responses with `if (!res.headersSent)`.
   - Upgraded `isAuthorized` to `crypto.timingSafeEqual` and tightened `isAllowedHost` to strict RFC1918 (`172.16-31`), CGNAT/Tailscale (`100.64-127`), and IPv6 `[::1]`.
7. **CLI Backend & Failover Resilience (`src/cli-backend.ts`, `src/provider-pool.ts`, `src/agent-runner.ts`)**:
   - Added 5-minute idle watchdog and 15-minute hard cap on CLI subprocesses, tightened Codex `ask` mode to `read-only` (only `auto` uses `workspace-write`), accumulated multiple Codex `agent_message` outputs, fixed numeric semver NVM sorting, and added Windows `where.exe` lookup.
   - Upgraded subscription `usage limit` errors to 5-minute cooldown and prevented mid-tool-loop failover to `cli://`.
8. **Persistence, Settings UX & Fine-Grained Reactivity (`src/storage.ts`, `src/store/useAppStore.ts`, `EngineDrawer.tsx`, `shortcuts.ts`, `ModelsTab.tsx`, `ConnectorsTab.tsx`, `Composer.tsx`, `ComposerPopovers.tsx`, `MessageList.tsx`, `PermissionsCard.tsx`, `App.tsx`)**:
   - Persisted `providerFailoverOrder`, `temperature`, and `maxTokens` across restarts; unified `estimatedContextTokens` + `contextPercent` in `useAppStore.ts`.
   - Fixed `Escape` dual-handler conflict (clears Settings search before closing) and switched `"cmd+f"` → `"mod+f"`.
   - Removed legacy duplicate Mobile Companion card from `ConnectorsTab.tsx` (which exposed raw relay query secrets).
   - Added stable `key` props to all 16 `<Each>` lists, memoized hot derived lists with `computed()`, wrapped mobile `applySnapshot` and model activation in `batch()`, auto-scanned local CLIs silently on `Models → Cloud` open, and made `ComposerPopovers` full-width on mobile with running/cached/custom local model sorting.

### P2 — Cross-Platform & CI Quality Gates
9. **Cross-Platform Helpers & Packaging (`src/platform.ts`, `scripts/package-macos.sh`, `scripts/verify-quality.mjs`, `.github/workflows/build-all.yml`)**:
   - Consolidated cross-platform `resolveNodeBinary()` and `openExternal()` in `src/platform.ts`.
   - Fixed `scripts/package-macos.sh` so `--thin` builds also inject macOS microphone/speech TCC keys before `codesign`.
   - Added mechanical zero-type-escape (`@ts-ignore` / `@ts-expect-error` / `as any`) enforcement to `scripts/verify-quality.mjs` and set `if-no-files-found: error` in `.github/workflows/build-all.yml`.

## Verification

- `node scripts/verify-quality.mjs` — PASS (556 locale keys, version parity, zero legacy imports, zero type escapes, valid skills, 34 changelog entries).
- `nsh check` — PASS (zero TypeScript errors).
- `nsh test` — PASS (`48/48` tests passing).
- `nsh build` & `bash scripts/package-macos.sh` — PASS (`Stoa.app` packaged and launched).
