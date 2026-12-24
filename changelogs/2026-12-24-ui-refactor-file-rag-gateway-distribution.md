# 2026-12-24 · Modular UI Declutter, File-Mounted RAG, Local AI Gateway & Cross-Platform Polish

## Background
With every verified local-LLM optimization now implemented in Stoa, the highest-leverage remaining gaps were product ergonomics, maintainability, and external reusability:
1. `App.tsx` had grown to `1,596` lines and crowded the top bar with a dozen tuning toggles.
2. Users needed to attach real local files for RAG, reuse GGUFs already downloaded by LM Studio/Ollama, search/export/branch threads, and capture voice input offline.
3. External editors (Cursor, VS Code, Zed) could not reuse Stoa's local/cloud routing directly.
4. Keychain & TTS were macOS-only, and macOS distribution lacked a `.dmg` + signing/notarization script and updater entry point.

## Changes Made
- **Modular UI Refactor & Engine Drawer**:
  - Split monolithic `App.tsx` (`1,596` lines → `~590` lines) into `src/components/Sidebar.tsx`, `src/components/EngineDrawer.tsx`, and `src/components/MessageList.tsx`.
  - Decluttered the top bar to essentials (`☰`, active thread/model, `Thinking`, `Engine (N)` drawer toggle, `Export MD`, `Quick Ask ⌘⇧K`), moving all low-level inference/routing/MCP/gateway controls into the collapsible `Engine & Tuning` drawer.
- **Daily-Driver Local Workflows**:
  - `src/rag.ts`: Added `pickLocalDocuments()` (native `Picker.pickFiles`) and multi-file `retrieveFromDocuments(docs, query, topK)` so users can mount `.md / .txt / code` files directly into zero-RAM local RAG.
  - `src/session-utils.ts`: Added `filterSessions` (sidebar search), `exportSessionToMarkdown` (with `<details>` Thinking blocks), and `forkSessionAtMessage` (`Edit & Branch`).
  - `src/engine.ts`: Added `discoverExternalGgufs()` (scans Stoa, LM Studio, HuggingFace, Ollama, and `llama.cpp` caches) and `downloadModelResumable()` (`curl -fSL -C -`).
  - `src/voice.ts`: Expanded offline TTS to Windows (`System.Speech`) and Linux (`espeak-ng` / `spd-say`), and added `recordAndTranscribeOffline()` using local `whisper-cli` + `rec`/`ffmpeg`.
- **Local OpenAI-Compatible AI Gateway**:
  - Added zero-dependency `scripts/stoa-gateway.mjs` + `src/gateway.ts` exposing `http://127.0.0.1:11435/v1` (`/health`, `/v1/models`, `/v1/chat/completions` streaming) so Cursor, VS Code, or Zed can share Stoa's local/cloud upstream.
- **Cross-Platform Security & Distribution**:
  - `src/keychain.ts`: Added Windows DPAPI (`ConvertFrom-SecureString`) and Linux `secret-tool` alongside macOS `/usr/bin/security`.
  - Added `scripts/package-dmg.sh` (`hdiutil` UDZO DMG with optional `--sign` and `--notarize`) and wired `nsh/updater`'s `promptForUpdate()` into `EngineDrawer`.

## Verification
- `nsh check`: 0 TypeScript errors across all modules and refactored components.
- `nsh test`: `9/9` tests passing (including multi-file RAG, session search/export/branch, resumable download args, speech cleanup, and `Engine & Tuning` drawer UI flow).
- `nsh build` + `nsh package --target macos`: Fresh `.nsh/out/Stoa.app` packaged cleanly.
