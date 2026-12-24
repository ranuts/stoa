# 2026-12-24 · Zen Editorial UI Redesign, `ranui` Light/Dark Theme Tokens & Maple Mono

## Background
Compared against flagship native AI desktop apps (Claude Desktop, Raycast AI, Linear, Zed), the previous UI still felt like a dark-blue engineering dashboard: 7 model cards crowded the sidebar, assistant replies were wrapped in nested boxes, the composer spanned full-width, and colors were hardcoded instead of semantic Light/Dark tokens.

## Evaluation of `ranui` & `atlas` Typography/Theme
- **Theme (`ranui` Light + Dark)**: Adopted 100% natively via `nsh.json` `"theme"` (`cssVars` for `light` and `dark`) + `setColorScheme("system" | "light" | "dark")`. Light mode maps exact `ranui` warm paper/ink tokens (`#ffffff` / `#f7f7f8` / `#111113` / `#e2e2e6` / `#0a6cff`), and Dark mode maps neutral carbon/ink (`#0c0c0e` / `#111114` / `#ededef` / `#24242b` / `#48aeff`).
- **Fonts (`atlas`)**: Bundled `Maple Mono` WOFF2 (`assets/fonts/maple-mono.woff2`, 72 KB, OFL-1.1) via `registerFont()` for code blocks and tabular telemetry. Kept crisp native OS UI typography (`-apple-system` / `PingFang SC`) for UI chrome instead of bundling ~10 MB CJK serif weights so the macOS DMG stays ~13 MB.

## Changes Made
1. **`nsh.json` & `src/theme.ts`**: Wired `ranui` Light/Dark semantic tokens, `Auto / Light / Dark` theme switcher, and `Maple Mono` registration.
2. **Calm Sidebar (`src/components/Sidebar.tsx`)**: Removed the 7-model wall from the sidebar; kept only clean thread list, search, and a compact bottom active-model status capsule.
3. **Borderless Editorial Stream (`src/components/MessageList.tsx`)**: Removed outer boxes on assistant replies (centered `700px` reading spine), right-aligned soft user pills, quiet disclosure Thinking cards, `Maple Mono` code cards, and a Welcome Screen showcasing `asset:/icon.png`.
4. **Tabbed `Models | Engine` Drawer & Floating Pill Composer (`src/components/EngineDrawer.tsx`, `App.tsx`)**: Consolidated all 7 models + Fit Guard into the `Models` drawer tab and upgraded the bottom bar into a centered `720px` Floating Pill Composer with `Thinking` positioned right beside attachments.

## Verification
- `nsh check`: 0 errors.
- `nsh test`: `9/9` passed (including `Theme: Auto -> Light -> Dark` and `Models` / `Engine & Tools` drawer tabs).
- `nsh build` + `nsh package --target macos --sign -` + `scripts/package-dmg.sh`: Rebuilt `.nsh/out/Stoa.app`, `.nsh/out/Stoa-macos.dmg`, and updated `/Applications/Stoa.app`.
