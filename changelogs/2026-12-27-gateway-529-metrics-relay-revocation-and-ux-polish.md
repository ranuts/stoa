# Gateway 529/Beta/Metrics, Relay Revocation Persistence, CLI Resume & UX Polish

**Date:** 2026-12-27

## Highlights

- **Relay Hibernation Revocation Persistence (`relay/src/index.ts`, `relay/index.test.ts`)**:
  - Persisted `StoaRoom.revokedClientIds` into `this.ctx.storage` (lazy-loaded on check, capped at 256 IDs) so revoked mobile devices remain blocked even after Cloudflare Durable Object hibernation/eviction, and added a unit test verifying storage persistence.
- **Local AI Gateway Router & Telemetry Upgrades (`gateway/src/upstream.ts`, `gateway/src/chat-api.ts`, `gateway/src/anthropic-api.ts`, `src/gateway-script.ts`, `src/gateway.ts`)**:
  - Expanded `isRetryableStatus` to include HTTP `402`, `500`, and Anthropic `529 Overloaded` so `/v1/messages` and `/v1/chat/completions` fail over cleanly on overload.
  - Forwarded `anthropic-beta` headers in Anthropic `/v1/messages` passthrough (preserving Claude Code prompt caching and extended thinking betas).
  - Fixed multimodal array `promptChars` length calculation (`measureMessageChars`), expanded cloud model prefix matching (`o1`/`o3`/`o4`/`gemini-`/`deepseek-`/`kimi-`/`glm-`), and added bidirectional local↔cloud auto-fallback.
  - Emitted `__stoa_metric` events from Gateway upstreams back to `src/gateway.ts` -> `src/provider-pool.ts` so IDE/CLI gateway traffic updates cooldowns, latency, and daily usage stats.
- **CLI Resume, Dynamic Local Router & macOS Symlink Fix (`src/cli-backend.ts`, `src/router.ts`, `src/tools/executor.ts`)**:
  - Unlocked `resumeSessionId` for Codex (`codex exec resume`) and Gemini (`gemini --resume`) in `streamCliBackend` alongside Claude.
  - Extended `recommendRoute()` with optional `RouterPoolHints` (`cachedLocalModels`) so it dynamically picks from downloaded local GGUFs rather than hardcoding only 3 IDs.
  - Scoped the symlink-outside-workspace block in `list_directory` and `read_text_file` to paths requested inside `workspaceDir`, preventing false rejections on user-approved macOS `/tmp` and `/var` reads.
- **Mobile Battery, WS Fast-Fail & Settings Polish (`src/controllers/lifecycle-controller.ts`, `src/remote-client.ts`, `src/components/SettingsHost.tsx`, `src/components/settings/ConnectorsTab.tsx`, `src/components/settings/NetworkTab.tsx`)**:
  - Paused Mobile LAN HTTP polling when backgrounded (`lifecycle() !== "active"`) to save battery.
  - Rejected in-flight `pendingCommands` immediately on Relay WebSocket drop instead of waiting 10s.
  - Debounced OS Keychain API key writes (400ms) in `SettingsHost.tsx`, added empty-search state to `ConnectorsTab.tsx`, and added start-gateway feedback when copying an empty API token in `NetworkTab.tsx`.

## Affected Files

- `relay/src/index.ts`
- `relay/index.test.ts`
- `gateway/src/upstream.ts`
- `gateway/src/chat-api.ts`
- `gateway/src/anthropic-api.ts`
- `src/gateway-script.ts`
- `src/gateway.ts`
- `src/cli-backend.ts`
- `src/router.ts`
- `src/tools/executor.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/remote-client.ts`
- `src/components/SettingsHost.tsx`
- `src/components/settings/ConnectorsTab.tsx`
- `src/components/settings/NetworkTab.tsx`

## Verification

- `bun gateway/build.ts`: passed
- `bun scripts/verify-quality.ts`: passed
- `bun scripts/test-gateway-e2e.ts`: passed
- `nsh check` & `nsh test`: passed
