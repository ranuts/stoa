# CLI Backend 2.0, 1-Click Web Retry, RAG Transparency & Modal Queue Controller

**Date**: 2026-12-25  
**Scope**: `feat(agent)` / `refactor(ui)`

## Highlights

1. **Official CLI Backend 2.0 (Native Session Resume & Image Attachments)**
   - Persisted per-session `cliSessionIds` on `Session` (`src/types.ts`) and parsed Claude Code CLI `session_id` events from NDJSON (`src/cli-backend.ts`). Subsequent turns automatically pass `--resume <sessionId>` with only the latest user message, transparently falling back to full history if a resume fails.
   - Materialized attached images to temporary files in `os.tmpdir()` with `finally` cleanup, passing `-i <path>` for Codex CLI and `--add-dir <tmpdir>` + file path reference for Claude/Gemini CLIs.

2. **Local Small-Model Optimization & 1-Click Web Search Retry**
   - Tightened `selectToolsForTurn()` (`src/tools/schema.ts`) when `routeTarget === "local"` and no workspace is bound: `open_app_or_url` and `run_applescript` are pruned unless the prompt explicitly mentions opening an app, URL, or macOS automation, preventing 7B–14B models from inventing URLs on live queries.
   - Added `isLiveFactQuery()` in `src/agent-runner.ts` to tag replies with `suggestWebSearchRetry` when Web Search is disabled and no live sources were retrieved, surfacing a 1-click **"Enable Web Search & Retry"** pill in `MessageList.tsx`.

3. **Memory & Local RAG Context Transparency**
   - Returned structured `excerpts` (`{ source, snippet }`) from `retrieveFromDocuments()` / `retrieveFromDocumentsHybrid()` (`src/rag.ts`) and persisted `recalledMemories` + `ragExcerpts` on `ChatMessage`.
   - Added a collapsible **"Recalled context"** disclosure inside `TurnProcessView.tsx` showing exact recalled memories and local RAG excerpts per turn.

4. **Architecture Cleanup (`src/controllers/modal-queues.ts`)**
   - Extracted the 3 FIFO promise-backed HITL modal queues (`requestToolApproval`, `requestAskUser`, `requestWebSetup`) and session approval cache from `App.tsx` into `createModalQueues(store)`.

## Affected Files

- `src/types.ts`
- `src/cli-backend.ts`, `src/cli-backend.test.ts`
- `src/rag.ts`, `src/tools/schema.ts`, `src/agent-runner.ts`
- `src/controllers/modal-queues.ts`, `App.tsx`
- `src/components/TurnProcessView.tsx`, `src/components/MessageList.tsx`
- `locales/en.json`, `locales/zh-CN.json`
- `src/modal-queues.test.ts`

## Verification

- `node scripts/verify-quality.mjs` — pass
- `nsh check` — pass (0 errors)
- `nsh test` — pass (58/58 tests)
- `nsh build` — pass
- `bash scripts/package-macos.sh` — slim macOS `.app` bundle rebuilt & launched
