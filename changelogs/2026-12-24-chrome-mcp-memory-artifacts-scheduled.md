# 2026-12-24: Local Chrome DevTools MCP, Memory, Artifacts Dock & Scheduled Tasks

## Summary
Upgraded Stoa into a full local AI workbench with direct Chrome browser automation & search (`chrome-devtools-mcp` over Stdio MCP + `read_chrome_tab`), inline model switching, clickable source citations, persistent Memory, a unified Right Workspace & Artifacts dock, local Scheduled Tasks, native selectable text, and smooth EMA-paced streaming Markdown.

## Changes
- **Local Chrome DevTools MCP & Active-Tab Reader** (`src/mcp-stdio.ts`, `src/harness.ts`, `src/web.ts`, `src/components/EngineDrawer.tsx`, `App.tsx`):
  - Implemented a newline-delimited JSON-RPC 2.0 Stdio MCP client connecting to the user's open Chrome via `chrome-devtools-mcp --autoConnect`.
  - Added 1-click `Local Chrome (MCP)` connect toggles in Settings → Integrations and the `+` Composer menu, prioritizing real Chrome search when connected.
  - Added zero-setup `read_chrome_tab` read-only tool to inspect the active macOS Chrome tab.
- **Right Dock (Workspace Files + Artifacts)** (`src/components/WorkspacePanel.tsx`, `src/components/MessageList.tsx`):
  - Unified right dock with `Files | Artifact` tabs, 1-click `Finder / Term / Code` open buttons, syntax-highlighted Artifact inspection, and native `FileDialog.saveFile` export.
- **Memory & Local Scheduled Tasks** (`src/components/MemoryAndScheduleModal.tsx`, `src/components/Sidebar.tsx`, `src/storage.ts`):
  - Added cross-session persistent Memory (auto-injected into System Prompt) and recurring local Scheduled Tasks with manual Run-Now triggers.
- **UX Polish & Streaming Engine** (`src/stream-smooth.ts`, `src/components/MessageList.tsx`, `App.tsx`):
  - EMA-rate 120ms target-buffer pacer + completed-block Markdown cache + inline trailing-character fade-in (no cursor bar) + native `<View selectable>` text selection + clickable `openUrl` links + inline Model quick-switcher popover + readable Diff/Command approval previews.

## Verification
- `nsh check`: 0 errors, 0 capability warnings.
- `nsh test`: 10/10 passing.
- Packaged `Stoa.app` + `Stoa-macos.dmg` (`15 MB`) and reinstalled to `/Applications/Stoa.app`.
