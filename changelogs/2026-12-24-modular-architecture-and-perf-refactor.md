# Modular Architecture & Performance Refactor

- **Date:** 2026-12-24
- **Scope:** `chaxus/stoa` code structure, maintainability, extensibility, render performance, and regression test coverage

## Background

Rapid feature iteration left `App.tsx` (~2,680 lines) and `src/components/EngineDrawer.tsx` (~1,272 lines) carrying too many mixed UI concerns, while `MessageList.tsx` re-parsed completed Markdown messages on every reactive pass and `WorkspacePanel.tsx` ran serial `fs.stat` calls on directory scans.

## Changes

### 1. Render & I/O Performance
- **`src/components/MessageList.tsx`**: Added a bounded LRU cache (`parseCompletedBlocksCached`, capacity 120) keyed by `msgId + length + content` so historical completed messages skip redundant `parseContentBlocks` passes during streaming or scroll updates.
- **`src/components/WorkspacePanel.tsx`**: Parallelized directory entry `fs.stat` checks with `Promise.all` instead of sequential `await` loops.

### 2. Modular Component Decomposition
- **`src/components/ApprovalModal.tsx` (94 lines)**: Extracted the human-in-the-loop tool approval dialog and exported `formatApprovalDetail` for unit testing.
- **`src/components/Composer.tsx` (540 lines)**: Extracted the sculptural `2+2` Composer, Queue/Steer bar, `@file` mention picker, `/` slash command menu, inline Quick Model Switcher popover, `+` attachment/tool popover, and voice/send controls from `App.tsx` (`2,680 → 2,210` lines).
- **`src/components/settings/` (`shared.tsx`, `GeneralTab.tsx`, `MemoryTab.tsx`, `ModelsTab.tsx`, `ConnectorsTab.tsx`, `AdvancedTab.tsx`)**: Split the 5 settings tabs and shared form primitives (`FormRow`, `SwitchRow`, `CTX_LABELS`, `SPEC_LABELS`) out of `src/components/EngineDrawer.tsx`, reducing `EngineDrawer.tsx` from `1,272 → 98` lines.

### 3. Declarative Connector Registry & Regression Tests
- **`src/connectors.ts` (82 lines)**: Extracted `CONNECTOR_CATALOG` and `filterConnectorCatalog` so adding a new MCP/connector requires appending a single declarative entry rather than editing UI JSX.
- **`App.test.tsx`**: Added regression coverage for `rewriteSearchQuery` local-workspace guards, `parseStreamingBlocksCached`, `formatApprovalDetail`, and `filterConnectorCatalog` (`11/11` passing).

## Verification

- `nsh check`: `0` type errors.
- `nsh test`: `11/11` passing (`246ms`).
- `bash scripts/package-macos.sh && bash scripts/package-dmg.sh`: Clean macOS `.app` and `.dmg` build, reinstalled to `/Applications/Stoa.app`.
