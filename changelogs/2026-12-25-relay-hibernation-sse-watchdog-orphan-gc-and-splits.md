# Relay Hibernation, SSE Stall Watchdog, Attachment Orphan GC, Module Splits & Bun-Only Policy

**Date:** 2026-12-25

## Highlights

1. **Cloudflare Relay Hibernation & Offline Push Hardening (`relay/src/index.ts`, `src/gateway-script.ts`)**
   - Persisted offline push state (`lastWasGenerating`, `lastApprovalKey`, `lastSeenAt`) onto the Desktop WebSocket attachment (`serializeAttachment` / `deserializeAttachment`) so Cloudflare Durable Object hibernation never drops offline reply/approval notifications.
   - Added `{ type: "request_state" }` handshake when a mobile client connects after DO hibernation with empty RAM state, prompting the desktop gateway to immediately push a fresh snapshot.
   - Wrapped `maybeSendOfflinePush` in `ctx.waitUntil(...)` with a 5s `AbortSignal.timeout` on webhook requests, and wired it into the HTTP `/stoa/v1/desktop/push` fallback endpoint as well.

2. **Gateway Memory IPC Sync & SSE Stall Watchdog (`src/gateway.ts`, `src/gateway-script.ts`, `App.tsx`, `src/client.ts`)**
   - Synced Gateway MCP `stoa_add_memory` writes back to the desktop store via stdout IPC (`__stoa_remote: "add_memory"`) so subsequent desktop `savePersistedState()` flushes never overwrite memories saved by external MCP clients.
   - Added a per-chunk idle stall watchdog (`DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000`, configurable via `streamIdleTimeoutMs`) to both OpenAI and Anthropic SSE readers in `src/client.ts` so stalled half-open streams fail fast cleanly.

3. **Orphan Attachment Garbage Collection & RAG Micro-Optimization (`src/storage-maintenance.ts`, `src/rag.ts`)**
   - Added `cleanupOrphanAttachments()` to scan `threads/*.jsonl` for `attachment://<name>` references and remove unreferenced `${dataDir}/attachments/*.b64` files past a 24h grace period, wired into `runStartupStorageMaintenance()`.
   - Maintained `bufLen` in O(1) inside `chunkDocument()` instead of re-joining lines on every blank line, and strengthened `getCachedDocChunks()` cache signatures with a middle slice.

4. **Structural Module Splits, Dead i18n Cleanup & Bun-Only Repository Policy**
   - Extracted `EMBEDDED_GATEWAY_SCRIPT` from `src/gateway.ts` into `src/gateway-script.ts` (`1,465 → 275` lines), simplified `scripts/test-gateway-e2e.ts` to import it directly, and added a `Bun.Transpiler` syntax validation gate to `scripts/verify-quality.ts`.
   - Extracted `src/voice-tts.ts` from `src/voice.ts` (`1,081 → 652` lines, reusing `resolveJsRuntimeBinary()`) and `src/components/settings/FailoverChainCard.tsx` from `src/components/settings/ModelsTab.tsx` (`831 → 781` lines).
   - Removed 13 unused legacy i18n keys from both `locales/en.json` and `locales/zh-CN.json` (`672 → 662` matched keys).
   - Added explicit **Section 0: Runtime & Tooling: Bun Only (Do NOT Use Node.js / npm)** to `AGENTS.md` so future contributors and agents never introduce Node/npm tooling.

5. **Expanded Unit Test Coverage (`71/71` tests)**
   - Added `src/client.test.ts` covering cross-chunk OpenAI & Anthropic SSE assembly, incremental `tool_calls` merging, and per-chunk idle stall timeout aborts.
   - Extended `src/storage-maintenance.test.ts` for `cleanupOrphanAttachments()` grace-period and startup GC behavior, and updated `src/gateway.e2e.test.ts` for `request_state` and `add_memory` IPC contracts.

## Verification

- `bun scripts/verify-quality.ts`: **11/11** checks passed (including new embedded gateway script syntax validation & 662/662 locale parity).
- `bun scripts/test-gateway-e2e.ts`: passed (401 auth, 403 Origin, `/v1/models`, `/v1/messages`, clean stdin-EOF exit).
- `nsh check`: 0 TypeScript errors.
- `nsh test`: **71/71** tests passed.
- `nsh build`: built cleanly (`1.2 MB` js, `4.1 MB` bytecode).
