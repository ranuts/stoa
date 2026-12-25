# 2026-12-25 — Local Storage Inspection, Model/Runtime/Credential & Thread Management

## Highlights
- **Storage Maintenance Engine (`src/storage-maintenance.ts`)**: Added full disk usage inspection across KV Cache snapshots (`kv-slots/`), regenerable temp caches (`voice/`, `spills/`, `/tmp/stoa-artifact-*.html`), incomplete GGUF downloads (`models/*.part`), on-demand runtime binaries (`runtime/`), downloaded GGUF & Whisper models (`models/*.gguf`, `models/ggml-*.bin`), and conversation threads (`threads/*.jsonl` + `index.json`).
- **Granular Safe Asset Management**:
  - `clearRuntimeCaches()` & `clearPartialDownloads()` for 1-click safe cache cleanup and `.part` fragment removal.
  - `deleteLocalModelFile()` with strict `${dataDir}/models/` containment for per-file GGUF/Whisper deletion (automatically stops running engine if active).
  - `clearRuntimeBinaries()` to uninstall/reset on-demand `llama-server` / `ffmpeg` / `whisper-cli` binaries.
  - `exportAllThreadsBackup()` / `saveThreadsBackupFile()` and `pruneOldUnpinnedThreads()` (30-day retention, always preserving pinned & active threads).
  - `summarizeExternalModelCaches()` (read-only footprint summary for HuggingFace / LM Studio / Ollama / llama.cpp) and `inspectStoredCredentials()` / `clearAllStoredCredentials()` (lists active Keychain / mobile sandbox credential slots without exposing secrets, with 2-step sign-out all).
  - `runStartupStorageMaintenance()` automatically evicts KV snapshots older than 14 days and temp artifact HTMLs older than 7 days on desktop startup.
- **Settings UI (`PrivacyTab.tsx`, `SettingsHost.tsx`, `EngineDrawer.tsx`)**: Added the complete **Local Storage & Cache** management section in `Settings → Privacy & Access` (indexed in `⌘F` search), plus bilingual `storage.*` keys in `locales/en.json` and `locales/zh-CN.json` and unit tests in `src/storage-maintenance.test.ts`.

## Verification
- `bun scripts/verify-quality.ts`: passed
- `nsh check`: passed (0 type errors)
- `nsh test`: passed (65/65 tests)
- `nsh build`: passed
