# 2026-12-29 — Mobile Native `nsh-extra` Integration (Speech, Camera & System Share)

## Summary
- Integrated the three high-value `nsh-extra` native modules (`speech`, `camera`, `share`) in one native build: real-time streaming Speech-to-Text, direct Camera capture from the mobile `+` menu, and native OS Share Sheet for message sharing and conversation export.

## Changes
- **`apps/stoa/nsh.json` & `apps/stoa/nsh.lock`**:
  - Uses pre-bundled `nsh-extra` (`^0.11.1`, features `camera`, `photos`, `share`, `speech`, `push`) with `capabilities.{speech,share}: true`.
- **Voice (`voice-controller.ts`, `VoiceRecordingBar.tsx`, `Composer.tsx`, `App.tsx`)**:
  - Added mobile streaming `Speech.start()` session lifecycle with live `voiceTranscript` signal, mid-session language switching (`auto` / `zh-CN` / `en-US` / `ja-JP` / `ko-KR`) preserving spoken prefix, graceful localized error handling, and one-tap insert (`✓`) or direct send (`↑`).
- **Camera (`images.ts`, `ComposerPopovers.tsx`, `Composer.tsx`, `App.tsx`)**:
  - Added `takeCameraPhoto()` (`Camera.takePhoto({ maxDimension: 1280, quality: 0.85 })`) and a **Take photo / 拍照** item in the mobile `+` menu.
- **Share (`MessageList.tsx`, `engine-actions.ts`)**:
  - Added **Share / 系统分享** to the mobile message long-press action menu and upgraded mobile conversation export (`handleExportSession`) to invoke the native OS Share Sheet (`Share.show`) with clipboard fallback.
