# Full-Repo Audit: P0/P1/P2 Security, Reliability, Perf & Monorepo Hardening

- **Date**: 2026-12-28
- **Scope**: `apps/stoa`, `apps/gateway`, `apps/relay`, `apps/site`, `packages/*`, `scripts/*`, `.github/workflows/*`, docs

## Summary

Resolved all P0, P1, and P2 findings from a full-repository post-Plan-B audit spanning security boundaries, inference/eval accuracy, runtime reliability, streaming/input hot-path performance, and monorepo typecheck/path hygiene.

## Highlights

### P0 — Security Boundaries & Installer
- **MCP double-`__` bypass**: Updated `isMutatingTool()` in `apps/stoa/src/harness/tools/schema.ts` to inspect `externalToolName(name)` (first `__`) and guard nested `__` destructive names, preventing tools like `mcp_srv__delete_repo__get_status` from bypassing `readonly` and HITL gates.
- **MCP OAuth SSRF & IPv6 false positive**: Validated `tokenEndpoint` inside `requestToken()`/`refreshMcpToken()`, routed DCR registration through `fetchSafeOAuth(..., 0)`, and required `:` before matching IPv6 ULA prefixes (`fc`/`fd`) so public domains like `fcm.googleapis.com` are no longer blocked (`apps/stoa/src/mcp-oauth.ts`).
- **macOS source fallback installer**: Updated `scripts/install.sh` to run `bun install --frozen-lockfile` before `scripts/package-macos.sh` and copy from `apps/stoa/.nsh/out/Stoa.app`.

### P1 — Inference, Eval, Runtime & Hot-Path Perf
- **Activated local anti-repetition sampling**: Passed `localModelId` & `localModelSpec` from `turn-controller.ts` to `agent-runner.ts` so ultra-low-bit models (`UD-IQ2`, `Neutrino-2`) actually receive their tuned `repeatPenalty`/`presencePenalty` profiles; fixed `failTrace` step counts.
- **Pure `@stoa/inference` hashing**: Replaced non-standard global `crypto.createHash` in `packages/inference/src/hf-search.ts` with a runtime-agnostic deterministic FNV-1a hex hash so `@stoa/inference` passes strict `tsc` and works in Bun/Node/browsers/Workers.
- **Centralized secret masking**: Extended `packages/core/src/secret-mask.ts` to cover `ED25519`/`PKCS8` PEM headers, Anthropic/OpenRouter keys, and deep payload masking (`maskSecretsInPayload`), removing the drifted duplicate in `apps/gateway/src/upstream.ts`.
- **Non-vacuous Layer B Eval**: Fixed `packages/eval/src/eval-harness.ts` (`toolsEnabled: true`, real tool names, and `HardwareProfile` fields) so safety pruning and 32GB/64K auto-tuner checks genuinely assert behavior.
- **Runtime & tool safety**: Closed stdin (`child.end()`) on Windows PowerShell TTS (`voice-tts.ts`); wired explicit `allowSensitiveRead` after HITL approval while continuing to block sensitive symlinks (`tool-loop.ts`, `executor.ts`); fixed Windows drive-letter symlink & case normalization (`sandbox.ts`, `executor.ts`); blocked overlapping alternation ReDoS (`(a|aa)+`); added 60s timeout on external MCP/Chrome calls & `web_search`; tightened `isReadOnlyShellCall()` (`git branch -D`, `git diff --output`, `rg --pre`) and added LRU eviction to undo backup cache (`hitl.ts`); added `"google-gmail"` & `"gateway-credentials"` to `clearAllStoredCredentials()` and `traces/`/`undo/`/`composer/` to storage inspection (`storage-maintenance.ts`, `SettingsHost.tsx`); hardened Gmail & OpenRouter OAuth refresh/401 retry/headers; serialized atomic Turn Trace writes (`trace.ts`); added file size cap and mobile char cap in `rag.ts`; fixed multi-line SSE frame parsing in `mcp.ts`; resolved `fermion`/`mlx_lm.server` paths and Windows `LOCALAPPDATA` GGUF caches (`engine.ts`).
- **Gateway, Relay & Remote**: Added `.catch()` recovery on `stateSends` (`apps/gateway/src/relay.ts`), fail-closed `hasToken()` (`apps/gateway/src/util.ts`), `/v1/models` timeout (`apps/gateway/src/chat-api.ts`), rebuilt `apps/stoa/src/gateway-script.ts`; excluded disconnecting/revoked sockets from Relay `peers` pushes and rejected empty desktop secrets (`apps/relay/src/index.ts`); preserved WebSocket `4001`/`4003` close codes and failed `pendingCommands` on `close()`/`ws.send()` errors (`remote-client.ts`).
- **Hot-path performance**: Memoized `TurnView` signals with `computed()`; replaced synchronous `snapshotAppStore()` inside the keystroke persistence watcher with zero-alloc `trackPersistedStoreSignals()` (`lifecycle-controller.ts`, `useAppStore.ts`); narrowed `stripLeakedToolCalls()` fast path, added incremental delta parsing & turn-end cleanup to `parseStreamingBlocksCached()` (`stream-smooth.ts`), fixed `<Each key>` in `MessageList.tsx`, and batched multi-signal writes in `turn-controller.ts`.

### P2 — Monorepo Quality Gates & Path Hygiene
- Added `tsconfig.json` for `packages/{core,inference,eval}` plus root `typecheck:packages` & `typecheck:apps` scripts and CI check.
- Expanded `scripts/verify-quality.ts` to verify all 6 versioned manifests, scan `apps/relay`, `apps/site`, and `scripts/` for type escapes, and block `node:*`/`crypto.createHash` inside pure packages.
- Fixed stale pre-Plan-B paths in `.gitignore`, `README.md`, `README.zh-CN.md`, `docs/publish-app-updates.md`, `apps/relay/README.md`, `apps/site/README.md`, `apps/stoa/src/inference/README.md`, `scripts/publish-ota.ts`, `scripts/package-macos.sh`, and protocol-relative link handling in `apps/site/src/web-markdown.ts`.

### P3 — Modular Decomposition, Reactivity Batching & Blind-Spot Test Coverage
- **Decomposed oversized entrypoints**: Extracted `apps/stoa/src/controllers/remote-command-handler.ts` from `apps/stoa/App.tsx`, extracted `apps/stoa/src/harness/turn-prompts.ts` & `apps/stoa/src/harness/turn-batch.ts` from `apps/stoa/src/harness/agent-runner.ts` (with full re-export compatibility), and extracted `apps/site/src/web-copy.ts` from `apps/site/src/web-app.ts` (while escaping thread/message ID attributes and guarding `Number(temp)` against `NaN`).
- **Batched multi-signal updates**: Wrapped multi-signal writes in `batch()` across `App.tsx`, `turn-controller.ts`, `engine-actions.ts`, `lifecycle-controller.ts`, and `SettingsHost.tsx`.
- **Closed blind-spot test gaps**: Added `apps/stoa/src/controllers/remote-command-handler.test.ts`, `apps/stoa/src/harness/permissions.test.ts`, `apps/stoa/src/harness/turn-batch.test.ts`, `apps/stoa/src/controllers/lifecycle-reactivity.test.ts`, `apps/stoa/src/audit-security-fixes.test.ts`, and `apps/site/src/web-markdown.spec.ts`.

## Verification

- `bun scripts/verify-quality.ts`
- `bun run typecheck:packages` & `bun run typecheck:apps`
- `bun run test:packages` & `bun run test:relay` & `cd apps/site && bun run test && bun run build`
- `bun run eval:harness` & `bun run bench:local -- --self-test` & `bun run test:e2e`
- `bun run check` & `bun run test` & `bun run build`
