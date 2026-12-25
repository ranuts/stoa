# 2026-12-25 — Stoa Sanctuary 3D Architectural Redesign, 4 Atmospheres, Transparent Favicon & `ranlexer` Highlighting

## Highlights

- **Procedural 3D Stoa Colonnade Canvas (`site/src/stoa-scene.ts`)**:
  - Zero-dependency TypeScript 3D perspective engine rendering a classical Greek Stoa colonnade fused with NieR-inspired monochrome sculptural architecture: stepped entablature cornices, dense fluted perimeter columns, delicate vertical fenestration slits, tapered inverted spires, flanking hanging pavilions, concentric 72-tick engraved astrolabe rings, drifting marble slivers, and a radial-lit horizon water mirror reflection with gentle ripples.
  - Supports 4 curated atmospheres (`day` 明 · `night` 暗 · `cerulean` 霁 · `dawn` 曦) with smooth mouse parallax, `prefers-reduced-motion` static fallback, and automatic pause on `visibilitychange`.
- **Living Sanctuary Home Workbench (`site/public/workbench.html`, `site/src/web-app.ts`, `site/src/web-markdown.ts`)**:
  - Full-bleed Sanctuary view with 4-corner cartographic crosshair reticles (`⌖`), engraved right-margin ruler ticks, top-left vertical poetic masthead (`斯多亚 / stoa · web`), top-right colophon (`斯多亚柱廊 · Portico of Local Mind`), floating plumb-line spatial callouts (`写作` / `代码` / `原理` / `中继` / `五端`), mirror horizon motto, frosted glass-ceramic Composer plinth, and bottom live serif clock + atmosphere switcher + spatial nav HUD.
  - Seamless transition into subdued frosted Reading Atelier when chatting, powered by `ranlexer/stream` multi-language syntax highlighting with bounded LRU cache, collapsible reasoning blocks, Markdown tables, pulsing streaming caret, slide-over Conversations drawer, and keyboard-navigable `⌘K` Command Palette (`↑/↓/Enter`).
- **Architectural Blueprint `/download` Monograph (`site/public/index.html`, `site/src/main.ts`)**:
  - Shared 3D Stoa Colonnade backdrop, 4-corner cartographic reticles, synced 4-atmosphere palette (`localStorage`), modular blueprint chamber grid (`01`–`05` across Desktop 3-column and Mobile 2-column blocks), framed Light/Dark screenshot plate, and preserved zero-JS SSR + JSON-LD + `/llms.txt` + `/releases.json`.
- **Transparent Favicons & Cache-Busting (`site/public/favicon.svg`, `site/public/favicon.png`, `site/scripts/build.ts`)**:
  - Replaced opaque RGB `favicon.png` (172 KB) with transparent RGBA `logo-mark.png` (15.8 KB) plus a crisp vector transparent `favicon.svg` (1.1 KB) so browser tabs show zero white box.
  - Added deterministic SHA-256 `?v=<hash>` query cache-busting on all JS/CSS/favicon links in both `/` and `/download/`.

## Verification

- `cd site && bun run deploy` succeeded (`stoa.chaxus.com`, 20 files, 73.2 KB JS + 448.4 KB CSS).
- Live verified in Chrome DevTools MCP across Day (`明`), Night (`暗`), and `/download` with zero console errors.
- `bun scripts/verify-quality.ts`, `nsh check`, and `nsh test` all passed.
