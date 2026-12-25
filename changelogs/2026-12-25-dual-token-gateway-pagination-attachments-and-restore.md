# 2026-12-25 — Dual-Token Gateway, Paginated MessageList, External Image Attachments & Backup Restore

## Highlights

### Security & Privacy
- **Gateway Dual-Token Isolation (`src/gateway.ts`)**: Separated LLM Proxy `AUTH_TOKEN` (`/v1/*`, `/mcp`) from Mobile Companion `COMPANION_TOKEN` (`/stoa/v1/*`, 5G Relay WS), so third-party IDE keys (Cursor / Claude Code / VS Code) can never control remote mouse/keyboard input or approve HITL prompts.
- **Sensitive Read Privacy Gate (`src/tools/schema.ts`, `src/tool-loop.ts`, `src/harness.ts`)**: Classified `read_clipboard` and `read_chrome_tab` as sensitive read tools (`isSensitiveReadTool`) requiring explicit HITL approval in `ask` mode and removed them from silent parallel execution.
- **URL-Strict Remote Pairing (`src/controllers/remote-bridge.ts`)**: Matched existing paired desktops strictly by `url` (preventing hostname-only overwrites) and batched multi-signal transitions.

### Performance, UX & Bundle Size
- **Paginated Scroll Windowing (`src/components/MessageList.tsx`)**: Added automatic upward paginated windowing (`PAGE_SIZE = 40`, auto-loading older pages on scroll-to-top or via top pill) on top of NSH's native virtualized `<List>`, plus unmount cleanup for `copyTimer`.
- **Externalized Image Attachments (`src/storage.ts`, `src/storage-maintenance.ts`)**: Large base64 image attachments (> 8 KB) are now written once to `${dataDir}/attachments/<id>.b64` and referenced as `attachment://...` in `threads/*.jsonl`, transparently hydrated on load (cutting JSONL size & serialization overhead on image-heavy threads).
- **Cached Mobile Sessions Snapshot (`src/controllers/lifecycle-controller.ts`)**: Reused memoized `sessions` snapshots during 180ms streaming pushes so live token frames no longer re-clone 20×40 messages on every tick.
- **Bundle Asset Slimming (`docs/`, `README.md`, `README.zh-CN.md`)**: Moved 368 KB of README screenshots out of `assets/` into `docs/` so they are excluded from compiled App bundles.

### Maintainability & Quality Gate
- **Thread Backup Restore (`src/storage-maintenance.ts`, `src/components/SettingsHost.tsx`, `src/components/settings/StorageCard.tsx`)**: Added `parseThreadsBackupJson()` and **Import Backup** button (JSON file picker on desktop, clipboard on mobile) to close the backup/restore loop.
- **Extracted `StorageCard.tsx` (`src/components/settings/StorageCard.tsx`, `PrivacyTab.tsx`)**: Slimmed `PrivacyTab.tsx` from 914 lines to 502 lines and fixed cross-platform `Ctrl+N`/`Ctrl+K`/`Ctrl+,` hints in `Sidebar.tsx`.
- **Stronger Mechanical Gate (`scripts/verify-quality.ts`)**: Added Check #9 (Homebrew Cask version parity) and Check #10 (explicit `key` prop on all `<Each>` lists).

## Verification
- `bun scripts/verify-quality.ts`: passed (10/10 checks)
- `nsh check`: passed (0 type errors)
- `nsh test`: passed (68/68 tests)
- `nsh build`: passed
