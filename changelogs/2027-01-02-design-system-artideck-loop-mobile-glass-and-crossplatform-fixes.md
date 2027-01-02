# 2027-01-02 — Design Constitution (`DESIGN.md`), Artideck Interactive Artifact Loop, Settings Ghosting Fix, Mobile Liquid Glass & Cross-Platform Hardening

## Highlights

- **Design System & Visual-Artifacts Skill (`DESIGN.md` + `visual-artifacts/SKILL.md`)**:
  - Codified Stoa's authoritative cross-platform design constitution in `DESIGN.md` (referenced from `AGENTS.md`): Warm Paper (`#fcfcfa`) / Smoked Obsidian (`#141519`) palette, macOS 27 / iOS 26 / Android 13 Liquid Glass elevation tiers, 44px/28px/8px/44pt geometry, dynamic `titleBar()` / `safeArea()` rules, and visual anti-patterns.
  - Added bundled `apps/stoa/skills/visual-artifacts/SKILL.md` teaching the Artideck-inspired `Pick → Comment → Verify` workflow (`Artboard`, `Interactive Bench`, `Slides`, `Verify Report`) wired to `window.stoa`.
  - Updated `apps/stoa/nsh.json` Light/Dark tokens to Warm Paper & Smoked Obsidian (verified WCAG AA >= 4.5:1 via `theme-contrast.test.ts`).
- **Artideck-Inspired Interactive Artifact Loop (`ArtifactPreview.tsx`, `WorkspacePanel.tsx`)**:
  - Injected bidirectional `window.stoa` bridge (`submit`, `pick`, `comment`, `verify`) over `<WebView onMessage>` so interactive choices and verification verdicts inside any Artifact flow directly back into the active Stoa conversation.
  - Added toggleable **Pin-Comment (`Annotate`)** mode directly on Artifact previews (element outline highlight + floating pin-comment popover capturing element description + note).
- **Critical Desktop P0/P1 Fixes**:
  - **Fixed Settings Transparent Bleed-Through Ghosting Bug** (`App.tsx`): moved `<SettingsHost>` outside the main workbench container and hid the underlying workbench (`visibility: "hidden", pointerEvents: "none"`) + `StatusStrip` while Settings is open — preserving chat/terminal/simulator state with zero text ghosting through Liquid Glass.
  - **Fixed Windows/Linux Caption-Button Collisions & macOS Fullscreen Insets** (`glass.ts`, `TaskSidebar.tsx`, `TaskWorkbench.tsx`, `WorkspacePanel.tsx`, `SourcesDrawer.tsx`, `EngineDrawer.tsx`, `SecondaryChatWindow.tsx`, `QuickAsk.tsx`): switched all hidden-titlebar headers to reactive `titleBarInsets()`.
  - **Fixed `TerminalTab.tsx` Exit-Code & PATH Bugs**: read `ExitResult.code` cleanly instead of checking `typeof code === "number"`, added `{ lines: true, env: userProgramEnv() }`, and Windows `"dir"` preset.
  - **Fixed `resizingPane` stuck overlay** (`onMouseLeave`), **macOS away-push `ioreg`** (`idle.ts` via `/usr/bin/env` + `nsh.json`), **Linux `/proc/meminfo` RAM detection** (`fit.ts` + `nsh.json`), and **IPv6 `::1` localhost Web Preview** (`WebPreviewTab.tsx` + `nsh.json`).
- **Mobile (iOS 26 / Android 13) Liquid Glass & UX Fixes**:
  - Extended `glass.ts` for iOS & Android (`glassMobilePillClass`, `glassMobileComposerClass`, `glassMobileSheetClass`) and upgraded `TopBar`, mobile `Composer`, `BottomSheet`, `WorkSheet`, `NotificationCenterModal`, `Sidebar`, `MessageList` FAB, and dark `RemoteScreenModal` HUD to native Liquid Glass with `ios={{ backdropMaterial }}` fallbacks.
  - Fixed 360px narrow-phone overflow in `VoiceRecordingBar`, `Sidebar` (`w-5/6 max-w-80`), `HomeIntro` (`< 430px` vertical stack), and `EngineDrawer` (`max-w-28` summary); added horizontal `safeArea().left/right` across mobile sheets/modals, 44pt touch targets, edge-swipe back navigation, `Haptics` feedback in `RemoteScreenModal`, and RTT latency display + `monitor` icon in `MobileRemoteHub`.
- **Relay, CLI & Site Fixes**:
  - `apps/relay/src/index.ts`: trimmed `env.RELAY_SECRET` once, cancelled pending push alarms & storage keys in `retire()`, added `X-Content-Type-Options: nosniff`, and added `ntfy` / `Gotify` compatibility in `sendOfflinePush()`.
  - `scripts/stoa-cli.ts`: added `--version`, Android ADB support for `sim open` & `sim screenshot`, Linux `lsof` PATH fallback, executable bit (`chmod +x`), clean stderr plain-mode errors, and `adeck`/`claude`/`codex` doctor checks.
  - `apps/site/`: added `html_handling: "drop-trailing-slash"` + `/download/` `no-cache`, fixed screenshot `2240×1480` aspect ratio CLS, raised `--fg-faint` contrast to WCAG AA, fixed `100vw` and frosted glass jump button in `workbench.html`.

## Verification

- `bun run verify:all` (12/12 checks passed, including `theme-contrast.test.ts` and new `formatArtifactFeedbackMessage` tests in `desktop-shell.test.ts`).
