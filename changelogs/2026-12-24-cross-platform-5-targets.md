# 2026-12-24 · Cross-Platform Adaptation & Packaging for macOS, Windows, Linux, iOS, and Android

## Background

Extended `chaxus/stoa` across all 5 native NSH targets (`macos`, `windows`, `linux`, `ios`, `android`) with platform-appropriate UX, hardware detection, process spawning guards, and automated packaging.

## Key Adaptations

- **Platform helpers (`src/platform.ts`)**: Distinguishes desktop (`macos`/`windows`/`linux`) vs. mobile (`ios`/`android`), maps shortcut labels (`⌘⇧K` vs. `Ctrl+⇧K`), and gates desktop-only APIs (`Tray`, `GlobalShortcut`, `<QuickAskPanel>`, `<Window>`).
- **Mobile responsive drawer & safe areas (`App.tsx`)**: Adds `safe-area-inset-top/bottom` padding, a `☰` sidebar toggle drawer (collapsed by default on mobile), and a LAN Wi-Fi / Cloud remote mode card on iOS/Android where child-process spawning is sandbox-disallowed.
- **Cross-platform RAM & engine discovery (`src/fit.ts`, `src/engine.ts`)**: Adds Linux `/proc/meminfo` RAM detection alongside macOS `sysctl`, Windows `llama-server.exe` + `%LOCALAPPDATA%` paths, and Linux `/usr/bin/llama-server` + `~/.local/share/stoa/models` paths.
- **Unified packaging & CI**: Added `scripts/package.sh` (all 5 targets + `web`), `scripts/package-windows.ps1`, and `.github/workflows/build-all.yml`.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 6/6 tests passed.
- `nsh build`: bundled cleanly to `.nsh/out`.
