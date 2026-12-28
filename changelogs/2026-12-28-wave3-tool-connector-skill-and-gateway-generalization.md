# 2026-12-28 — Wave 3: Shared Protocol, Gateway Host Adapter, ToolRegistry, SearchProviderRegistry, & Unified OAuth/Connectors/Skills

## Highlights

- **Shared Protocol Package (`@stoa/core/protocol`) & Zero Cross-App Relative Imports**:
  - Moved `e2ee.ts`, `gateway-protocol.ts`, and Relay constants (`WS_PROTOCOL`, `ROOM_ID_PATTERN`, `toE2eeEnvelope`) into pure `@stoa/core/protocol`.
  - Replaced all 14 `../../stoa/src/*` imports in `apps/gateway/src/*` and duplicated envelope definitions in `apps/relay/src/index.ts`.
- **Gateway OS Host Adapter & Build-Time Version (`apps/gateway`)**:
  - Extracted `apps/gateway/src/platform/host-adapter.ts` (`DesktopHostAdapter` + `getDesktopHostCapabilities()`) and surfaced `capabilities` (`screenCapture`, `inputControl`, `primaryMod`, `platform`) in `/stoa/v1/status`.
  - Unified `upstream.ts`, `chat-api.ts`, and `anthropic-api.ts` onto `@stoa/inference` (`resolveProviderCapabilities`, `buildChatUrl`), and injected `mcp.ts` `serverInfo.version` at build time from `apps/stoa/nsh.json` in `apps/gateway/build.ts`.
- **Co-Located `ToolRegistry`, MCP `ToolAnnotations`, & Typed `RiskReasonCode`**:
  - Added `apps/stoa/src/harness/tools/registry.ts` with `McpToolAnnotations` (`readOnlyHint`, `destructiveHint`) wired into `mcp.ts`, `mcp-registry.ts`, and `schema.ts`.
  - Added typed `RiskReasonCode` across `hitl.ts`, `tool-loop.ts`, `sandbox.ts`, and `approval-text.ts` (replacing brittle English prose string keys while keeping legacy fallback).
  - Unified `ToolActivityTimeline.tsx` `describeToolCall` onto `ToolRegistry` + `isExternalTool`/`toolDisplayName` (fixing `gmail__` and `mcp_<server>__` icon & label drift).
- **`SearchProviderRegistry` (Fixes Tavily/Brave `web_search` Gap)**:
  - Created `apps/stoa/src/search-registry.ts` unifying Chrome MCP, Tavily, and Brave search providers and wired it into `agent-runner.ts`, `tool-loop.ts`, and `executor.ts` so `web_search` works with configured Tavily/Brave keys even when Chrome MCP is not connected.
- **Unified Loopback OAuth, `ConnectorRegistry`, `SKILL.md` Metadata, & Voice STT Capabilities**:
  - Created `apps/stoa/src/oauth-loopback.ts` and deduplicated `openrouter-oauth.ts` & `gmail.ts` onto it.
  - Created `apps/stoa/src/connector-registry.ts` (`BuiltinConnectorProvider` for Gmail + declarative `resolveConnectorRuntime`) eliminating `switch (entry.id)` in `ConnectorsTab.tsx` and `url.includes("github")` in `engine-actions.ts`.
  - Preserved bilingual `labelZh`/`description`/`descriptionZh` in `skills-loader.ts` & `commands.ts`, and migrated `voice.ts` STT endpoint/model selection to `ProviderCapabilities.stt`.

## Verification

- `git grep "\.\./\.\./stoa/src/" apps/gateway/src/` → 0 matches
- `bun apps/gateway/build.ts && bun scripts/verify-quality.ts` → 12/12 passed
- `bun run typecheck:packages && bun run typecheck:apps && bun run check` → 0 errors
- `bun run test:packages && bun run test:relay && (cd apps/site && bun run test && bun run build) && bun run eval:harness && bun run bench:local -- --self-test && bun run test:e2e && bun run test && bun run build` → all green
