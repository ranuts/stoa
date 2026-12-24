# 2026-12-24: Sculptural Composer, ⌘K Command Palette & Multi-Provider Web Grounding

## Summary
Elevated Stoa's desktop craft with a converged `2+2` Composer, global `⌘K` Command & Full-Text Search Palette, tactile hover/press micro-animations, clean friendly model names, and reliable proactive Search-Then-Inject live web grounding.

## Changes
- **Proactive Multi-Provider Web Grounding** (`src/web.ts`, `App.tsx`): Upgraded live web access from passive tool-calling to proactive Search-Then-Inject grounding when `Web` is enabled — combining short follow-up turns with recent context, running a sub-second Open-Meteo real-time weather fast-path for weather queries, and cascading Bing RSS (with automatic `zh-CN` market routing for CJK) → DuckDuckGo HTML for general search.
- **Sculptural `2+2` Composer** (`App.tsx`): Converged the scattered 4-button toolbar into a circular `+` menu button (File, Image, Paste Screenshot, Web Search, Thinking, `/ Skills`) plus a clean model/mode capsule (`Qwen3.5-9B · Thinking · Web`), paired with Voice & Send circles on the right.
- **Global `⌘K` Command & Full-Text Search Palette** (`src/components/CommandPalette.tsx`, `src/components/Sidebar.tsx`, `App.tsx`): Replaced the bulky sidebar input with a quiet `Search ⌘K` trigger; `⌘K` opens a centered floating palette showing Quick Actions, recent threads, and 2-line matching message-body snippets with Esc-to-clear-then-close.
- **Friendly Model Display Names & Tactile Micro-Animations** (`App.tsx`, `src/components/Sidebar.tsx`, `src/components/MessageList.tsx`, `src/components/EngineDrawer.tsx`): Stripped raw `.gguf` suffixes from top-bar model labels and added `transition-all duration-150` + tactile `active:scale-[0.92..0.98]` feedback across controls.

## Verification
- `nsh check`: 0 errors, 0 capability warnings.
- `nsh test`: 10/10 passing.
- Verified zero external reference strings across source and changelogs.
- Rebuilt and installed `/Applications/Stoa.app` + `Stoa-macos.dmg`.
