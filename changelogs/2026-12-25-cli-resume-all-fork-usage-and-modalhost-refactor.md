# Codex/Gemini CLI Resume, Fork-From-Message, Usage Savings & Architecture Slimming

**Date**: 2026-12-25  
**Scope**: `feat(stoa)` / `refactor(arch)`

## Highlights

1. **Full CLI Session Continuity (`claude` + `codex` + `gemini`)**
   - Extended `src/cli-backend.ts` to support Codex `exec resume <thread_id>` (parsing `thread.started` events) and Gemini `--resume <session_id>` (parsing `init`/`result`/`message` `session_id`), with automatic fallback to full history if resume fails.

2. **Fork-From-Message & Daily Usage / Savings Strip**
   - Added `forkSessionAtMessage()` (`src/controllers/session-actions.ts`) and a quiet `git-branch` button in `MessageList.tsx` to fork any assistant reply into a new branched thread with the inherited-history divider.
   - Added `getDailyUsageSummary()` (`src/provider-pool.ts`), recorded local turns alongside cloud turns (`src/agent-runner.ts`), and displayed a compact daily local-tokens-saved vs cloud-spend line inside `ModelsTab.tsx`.

3. **Architecture Slimming (`App.tsx` & `src/agent-runner.ts`)**
   - Extracted all overlays/modals and the floating Toast from `App.tsx` into `src/components/ModalHost.tsx`, and remote pairing/switching into `src/controllers/remote-bridge.ts` (reducing `App.tsx` by ~250 lines).
   - Extracted single-tool HITL policy, backup capture, live shell output, and MCP/Chrome/local dispatch from `src/agent-runner.ts` into `src/tool-loop.ts` (reducing `agent-runner.ts` by ~250 lines).

## Verification

- `node scripts/verify-quality.mjs` — pass
- `nsh check` — pass (0 errors)
- `nsh test` — pass (61/61 tests)
- `nsh build` & `bash scripts/package-macos.sh` — pass
