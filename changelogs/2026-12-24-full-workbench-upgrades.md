# 2026-12-24: Full Workbench Upgrades (All 4 Tiers)

## Background
Following the DeepSeek Harness architecture & UX audit, Stoa had 14 remaining high-leverage gaps across daily chat ergonomics, autonomous agent depth, local model observability, and durable storage/distribution.

## Implemented Changes

### Tier 1 — High-Frequency Chat UX & Rendering
- **Streaming Auto-Scroll + Jump-to-Bottom** (`src/components/MessageList.tsx`): Migrated message stream from `<Scroll>` to NSH `<List initialScrollAtEnd maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80, animated: true }}>` with a floating circular Jump-to-Bottom button when scrolled > 140px above the end.
- **Zero-Dependency Syntax Highlighting** (`src/syntax.ts`, `src/components/MessageList.tsx`): Added a lightweight tokenizer covering TS/JS, Python, Rust, Go, JSON, Bash, SQL, and CSS with `ranui` Light/Dark color palettes.
- **Inline Message Editing** (`src/components/MessageList.tsx`, `App.tsx`): Clicking `Branch` on a user message opens an inline multiline editor with `Save & Branch` / `Cancel` directly inside the thread.
- **Sidebar Time Grouping & Right-Click Context Menu** (`src/components/Sidebar.tsx`): Grouped threads into `Pinned / Today / Yesterday / Previous 7 Days / Earlier`, wired full-text search across message bodies (`searchSessionsFullText`), and added native `Menu.popup` with SF Symbols (`Pin / Rename / Export MD / Delete`) + inline rename.
- **Queue / Steer + `Esc` Stop** (`App.tsx`): Submitting while streaming queues follow-up prompts with a slim Queue bar + `Steer now` button; pressing `Esc` dismisses modals or aborts active streaming.
- **Drag-and-Drop + `@file` Mentions + PDF/DOCX Extraction** (`src/rag.ts`, `App.tsx`): Added root `onFileDrop` overlay, `@` inline file mention picker over mounted docs & workspace files, and macOS `/usr/bin/textutil` + Quartz/Python PDF text extraction.

### Tier 2 — Agent Harness & Presets
- **N-Step Autonomous Agent Loop** (`src/harness.ts`, `App.tsx`): Upgraded fixed 2-turn tool synthesis to an N-step loop (`MAX_AGENT_STEPS = 8`) protected by `RepeatCallGuard` and `spillAndCompactToolOutput`.
- **Human-in-the-Loop Approval UI & Workspace Binding** (`src/harness.ts`, `App.tsx`, `src/components/EngineDrawer.tsx`): Added `write_text_file` and `run_shell` tools gated by an explicit `Tool Approval Required` modal (`Allow Once / Allow Session / Deny`) and optional `FileDialog.openFolder` workspace binding.
- **Agent Presets & Custom System Prompt** (`src/components/EngineDrawer.tsx`, `App.tsx`): Exposed `PRESETS` (`Fast 9B / Deep Think / Triage 4B / Logic 12B`) and an editable Custom System Prompt override in Settings → General.

### Tier 3 — Local Model Management & Live Observability
- **Custom Local `.gguf` Import** (`src/models.ts`, `src/engine.ts`, `src/components/EngineDrawer.tsx`, `App.tsx`): Added `FileDialog.openFile` `.gguf` picker (and drag-drop `.gguf` auto-import) with automatic quant/size detection and Fit Guard evaluation.
- **Download Progress Bar & Cancel** (`src/engine.ts`, `src/components/EngineDrawer.tsx`): Parsed `curl` transfer percentage into a live progress bar with a `Cancel` button (`cancelActiveDownload`).
- **Live Engine RSS Memory Monitor** (`src/engine.ts`, `App.tsx`): Polls real `llama-server` RSS via `/bin/ps -o rss= -p <pid>` every 5s and displays live GB RAM in the top bar and Models tab.

### Tier 4 — Durable Storage & Distribution
- **Split `index.json` + `threads/<id>.jsonl` Storage** (`src/storage.ts`): Replaced monolithic `stoa-state.json` writes with lightweight `index.json` + per-thread `.jsonl` files (with transparent automatic migration from legacy `stoa-state.json`).
- **Homebrew Cask Formula** (`packaging/homebrew/stoa.rb`): Added Cask definition for one-line macOS install (`brew install --cask --no-quarantine`).

## Verification
- `nsh check`: `0` type errors.
- `nsh test`: `10/10` tests passing.
- `bash scripts/package-macos.sh` + `bash scripts/package-dmg.sh`: verified clean `.app` + `.dmg` build and reinstalled to `/Applications/Stoa.app`.
