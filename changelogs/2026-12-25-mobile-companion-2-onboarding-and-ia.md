# Mobile Companion 2.0: First-Run 2-Path Onboarding & Desktop-Noise Purge

**Date**: 2026-12-25  
**Scope**: `feat(mobile)` / `ux(ia)`

## Highlights

1. **First-Run 2-Path Mobile Onboarding (`WelcomeStage.tsx`)**
   - When Mobile has neither a paired Desktop nor a configured Cloud API, replaces the generic desktop welcome with a native 2-path onboarding stack:
     - **Path 1 (Recommended)**: **Connect Your Computer** with plain-language 3-step guide (Start Gateway → Scan QR / Copy link → Tap below) and a soft accent 1-tap clipboard pairing CTA (`bg-accent`).
     - **Path 2**: **Use Cloud API Directly** opening straight into Cloud Providers.

2. **Mobile Information Architecture Cleanup**
   - **`ModelsTab.tsx`**: Automatically enters `cloudOnly` mode on mobile (`!props.desktop`), hiding Local GGUF models, Auto-Route, HF Hub, desktop RAM/RSS stats, and local CLI backends so phone users see only actionable Cloud API providers.
   - **`Sidebar.tsx` & `App.tsx`**: Widened mobile drawer (`w-72`) and hid desktop-only `Scheduled Tasks`.
   - **`TopBar.tsx`**: Replaced cryptic bare terminal icon for Remote Screen with a clearly labeled pill (`屏幕` / `Remote Screen`).
   - **`NetworkTab.tsx`**: Replaced harsh full-width white button & raw `stoa://pair?url=...` input with the 3-step plain-language guide, soft accent CTA, and progressive-disclosure manual pairing input.

## Verification

- `bun scripts/verify-quality.ts` — pass
- `nsh check` & `nsh test` — pass (77/77 tests)
- `nsh build`, `bash scripts/package-macos.sh` & `nsh package --target android --abi arm64-v8a` — pass
