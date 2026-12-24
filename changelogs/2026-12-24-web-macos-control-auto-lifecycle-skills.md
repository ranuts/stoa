# 2026-12-24: Web Search, macOS Control, Seamless Auto-Lifecycle & Custom Skills

## Summary
Upgraded Stoa from a manual local chat client into an always-ready background macOS AI workbench with live web access, native AppleScript/app automation, Google-inspired custom `/` Skills, file line-slicing, and smarter out-of-the-box defaults.

## Changes
- **Zero-Key Web Search & URL Fetch** (`src/web.ts`, `src/harness.ts`, `App.tsx`): Added `web_search` (DuckDuckGo HTML) and `fetch_url` (HTML-to-text extractor), plus a Composer `Web / 联网` pill (ON by default) and `/web` slash command.
- **macOS Local Control & File Slicing** (`src/harness.ts`, `nsh.json`): Added `read_clipboard`, `run_applescript`, `open_app_or_url` (mutating tools gated by the Approval Modal), and `startLine`/`endLine` slicing on `read_text_file`.
- **Seamless Auto-Start, Background Tray & Auto-Release** (`App.tsx`, `src/storage.ts`, `src/components/EngineDrawer.tsx`):
  - Auto-warms `lastModelId` (or first cached model) on launch and restores its KV slot.
  - Enabled `Application.setQuitMode("explicit")` so closing the main window hides Stoa to the macOS Menu Bar instead of quitting; after 2 minutes hidden in background, saves KV to SSD and frees RAM, then auto-wakes on Dock reopen or next prompt.
- **Custom `/` Skills Library** (`src/commands.ts`, `src/components/EngineDrawer.tsx`): Added reusable user-defined `/skill` templates (preloaded with `/summarize`, `/translate`, `/review`) with inline add/delete in Settings → General.
- **Smarter Defaults & Clean Storage** (`src/storage.ts`, `App.tsx`): Removed legacy `stoa-state.json` migration, and enabled `toolsEnabled`, `cpuMoeOffload`, and `webSearchEnabled` by default while keeping `ecoMode` and `strictJson` opt-in.

## Verification
- `nsh check`: 0 errors.
- `nsh test`: 10/10 passing.
- `bash scripts/package-macos.sh && bash scripts/package-dmg.sh`: rebuilt and reinstalled `/Applications/Stoa.app`.
