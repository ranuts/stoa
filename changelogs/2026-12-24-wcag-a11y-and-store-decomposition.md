# WCAG 2.1 AA Contrast, Accessibility & Store/Controller Decomposition

- **Date:** 2026-12-24
- **Scope:** Light/Dark WCAG 2.1 AA contrast compliance, full `accessibilityLabel` + hit-target upgrades, and further modular decomposition of `App.tsx`, `Composer.tsx`, and `MessageList.tsx`

## Changes

### 1. WCAG 2.1 AA Theme & Syntax Contrast Fixes
- **`nsh.json`**: Darkened light `muted-foreground` from `#6e6e78` to `#63636e` (`5.30:1` on `muted` `#f0f0f2`, `5.97:1` on `#ffffff`) and sharpened `input` border contrast (`#d4d4dc` light / `#32323c` dark).
- **`src/syntax.ts`**: Upgraded dark-mode comment token from `#71717a` (`3.80:1`) to `#8e8e98` (`5.75:1` on `#141418`) and light comment to `#63636e`.
- **`src/components/settings/ModelsTab.tsx`**: Switched hardware-fit status text to theme-aware WCAG AA greens/ambers (`#15803d` / `#b45309` light; `#4ade80` / `#fbbf24` dark).
- **`src/QuickAsk.tsx`**: Replaced hardcoded `#c94a4a` / `#4f7da0` inline styles with semantic tokens (`bg-destructive`, `text-destructive`, `text-accent`).

### 2. Accessibility & Keyboard Ergonomics
- Added bilingual `accessibilityLabel` attributes and enlarged hit targets (`24×24px`–`32×32px`) on icon-only and `×` close/remove controls across `TopBar`, `Composer`, `ComposerPopovers`, `MessageList`, `MarkdownBlocks`, `WorkspacePanel`, `CommandPalette`, `EngineDrawer`, `QuickAsk`, `GeneralTab`, `MemoryTab`, and `ConnectorsTab`.
- Enabled `autoFocus` on the `⌘K` `CommandPalette` search `<Input>`.

### 3. Modular Decomposition
- **`src/store/useAppStore.ts` (362 lines)**: Centralized reactive signals, `hydrateAppStore`, and `snapshotAppStore`.
- **`src/controllers/engine-actions.ts` (298 lines)**, **`src/controllers/shortcuts.ts` (71 lines)**, **`src/controllers/slash-actions.ts` (77 lines)**: Extracted engine/MCP/gateway/workspace/voice actions, keyboard shortcut dispatcher, and `/` slash-command dispatcher, reducing `App.tsx` to `1,083` lines (down from `2,680`).
- **`src/components/ComposerPopovers.tsx` (296 lines)** & **`src/components/MarkdownBlocks.tsx` (242 lines)**: Split `Composer.tsx` (`540 → 291` lines) and `MessageList.tsx` (`647 → 426` lines).

## Verification

- `nsh check`: `0` errors.
- `nsh test`: `11/11` passing (`293ms`).
- `bash scripts/package-macos.sh && bash scripts/package-dmg.sh`: Clean build, reinstalled `/Applications/Stoa.app`.
