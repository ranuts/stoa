# 2027-01-02 — Sidebar Layout, Locale-Aware Fast Whisper Dictation & Solid Stop Icon

## Summary

Addressed three desktop/mobile UX polish issues: removed redundant sidebar timestamp columns that squeezed thread titles, bound default speech-to-text language to the active UI locale while accelerating local Whisper transcription, and unified the stop button icon to a filled Lucide/shadcn rounded square.

## Key Changes

- **Cleaner sidebar thread list (`apps/stoa/src/components/task/TaskSidebar.tsx`, `apps/stoa/src/components/Sidebar.tsx`)**: Removed per-row `shortTime` labels (and `TaskSidebar`'s unused 60s `now` timer) so thread titles use the full horizontal width while keeping status dots and pin indicators.
- **Locale-aware, faster voice transcription (`apps/stoa/src/controllers/voice-controller.ts`, `apps/stoa/src/voice.ts`, `apps/stoa/src/voice-dictation.test.ts`)**:
  - Default `voiceLang` to follow `store.locale()` (`zh-CN` -> `"zh"`, `en` -> `"en"`) instead of `"auto"`, automatically tracking locale changes unless manually overridden.
  - Raised `whisper-server` cold probe timeout from `1500ms` to `4500ms` (preventing cold Metal shader compilation from failing the warm daemon probe and falling back to slow cold `whisper-cli`), switched readiness checks to `/health`, added `-nt -sns -t <threads>` and Simplified Chinese guidance prompts across local server, CLI fallback, and cloud Whisper, and added a sub-millisecond PCM silence pre-check (`isSilentPcmWav`) to prevent hallucinations and fallback delays on silent clips.
- **Unified stop icon (`apps/stoa/assets/icons/square.svg`, `apps/stoa/src/components/Composer.tsx`)**: Replaced the thin hollow stroked square SVG with a solid filled rounded Lucide/shadcn stop square (`rx="2.5"`) sized cleanly (`12px` desktop / `14px` mobile) inside the circular stop button.

## Verification
- `bun run verify:all` (12/12 passing under `nsh 0.12.0`)
- Published OTA build #33.
