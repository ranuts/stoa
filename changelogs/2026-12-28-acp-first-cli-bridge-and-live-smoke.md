# 2026-12-28 — ACP-First CLI Agent Event Bridge & Real-Binary Live Smoke Suite

## Highlights

Upgrades Stoa's external CLI integration to an **Agent Client Protocol (ACP v1)** first architecture with full event bridging into Stoa's native UI, and introduces a zero-mock real-binary / real-OS live smoke suite (`bun run smoke:live`).

### 1. Pure-TS ACP v1 Protocol & Persistent Session Pool
- **`packages/core/src/protocol/acp.ts`**: Runtime-agnostic ACP v1 JSON-RPC 2.0 wire types and normalization helpers (`normalizeAcpSessionUpdate`, `selectAcpPermissionOption`, `matchAcpModeId`) exported from `@stoa/core/protocol`.
- **`apps/stoa/src/acp-client.ts`**: Zero-dependency persistent `AcpClient` + pool (10-minute idle TTL) speaking `initialize`, `session/new`, `session/load`, `session/set_model`, `session/set_mode`, `session/prompt`, `session/cancel`, real-time `session/update` streaming (`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`), inline multimodal image blocks, and bidirectional `session/request_permission` HITL callbacks.

### 2. ACP-First CLI Backend & Upgraded Claude/Codex Fallback Bridge
- **`apps/stoa/src/cli-backend.ts`**:
  - Added declarative `acp` transport metadata for `agy` (`agy acp --stdio` native), `claude` (`claude-agent-acp` / `claude-code-acp`), `codex` (`codex-acp`), and `gemini` (`gemini --experimental-acp`), exposing `transport: "acp" | "cli"` (badged in `CliBackendsCard.tsx`).
  - Upgraded `streamCliBackend` to execute over persistent ACP first (zero cold-start hooks, live HITL approvals via `AskSheet`), falling back cleanly to CLI `stream-json` when an adapter is not yet installed.
  - Fixed Claude CLI fallback bugs: replaced deprecated `--permission-mode default` with `plan` in non-interactive `ask` mode, checked `loginExpiresAt` in `parseClaudeAuthStatusOutput`, parsed `is_api_error_message` / `tool_use` / `tool_result` / `permission_denials`, prevented text gluing after tool calls, and stopped duplicating `assistant` + `result` fallback text.
  - Added Codex `command_execution` / `file_change` / `mcp_tool_call` / `web_search` tool event parsing.
- **`apps/stoa/src/harness/agent-runner.ts`**: Stopped polluting external ACP/CLI agents with Stoa-internal tool instructions (`read_text_file`, `publish_artifact`), and wired `onToolEvent`, `onPlanUpdate`, `onPermissionRequest`, and `onPermissionDenied` directly into Stoa's `ToolActivityTimeline`, `Deliverables`, `Plan`, and `AskSheet`.
- **`apps/stoa/nsh.json` & locales**: Added `claude-agent-acp`, `claude-code-acp`, `codex-acp`, `opencode` (plus `.cmd`) to process allowlist and added `notices.cliPermissionDenied` in `en.json` & `zh-CN.json`.

### 3. Real-Binary & Real-OS Live Smoke Suite (`scripts/smoke-live.ts`)
- Added `bun run smoke:live` to empirically verify real host macOS JXA (`ObjC.import("Foundation")` + `NSProcessInfo.environment.objectForKey`, `CGDisplayBounds`), `screencapture -R`, `ffmpeg`, real `claude` / `codex` CLI flags, and a live `agy acp --stdio` `initialize` → `session/new` → `session/prompt` turn with zero mocks.

## Verification
- Passed `bun run smoke:live` against real local `agy acp --stdio`, `claude`, `codex`, `ffmpeg`, and macOS `osascript` / `screencapture`.
- Passed `bun scripts/verify-quality.ts`, `bun run typecheck:packages`, `bun run typecheck:apps`, `bun run test:packages`, `bun run test:relay`, `bun run eval:harness`, `bun run check`, `bun run test`, and `bun run build`.
