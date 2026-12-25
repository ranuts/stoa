# 2026-12-25 — Minimalist Warm-Editorial Web Polish (`/` and `/download`), `ranlexer` Highlighting & Transparent Favicons

## Highlights

- **Returned to Authentic Minimalist Warm-Editorial Design (`/` & `/download`)**:
  - Removed the experimental procedural 3D canvas (`site/src/stoa-scene.ts`) in favor of our signature serene Monochrome / Warm-Editorial aesthetic aligned with `chaxus/atlas`, `chaxus/ran`, and Claude.ai's three-layer surface hierarchy:
    - Light: warm stone sidebar (`#F3F2EE`) → warm paper canvas (`#FAF9F6`) → elevated pure-white Composer card (`#FFFFFF`).
    - Dark: deep charcoal rail (`#141413`) → warm charcoal canvas (`#191918`) → elevated dark Composer (`#222220`).
  - Eliminated all 6 visual friction points caught in screenshot review:
    1. Removed duplicate sidebar toggle button (`[◫]` appears in TopBar only when sidebar is collapsed or on mobile).
    2. Hid empty new threads from sidebar history until a first message is sent (replaced with a quiet local-privacy note).
    3. Moved connection status (`Preview Mode` / active provider / `5G Relay`) to a calm sidebar footer card, removing the redundant gray banner below starter chips.
    4. Disabled browser faux-italic on Chinese headings while preserving `Newsreader` italic on English headings.
    5. Shortened the Composer placeholder and elevated the Composer chassis (`24px` radius, dual ambient shadow).
    6. Kept full `ranlexer/stream` multi-language syntax highlighting, Markdown tables, pulsing streaming caret, and `⌘K` keyboard navigation (`↑/↓/Enter`).
- **Harmonized `/download` (`site/public/index.html`, `site/src/main.ts`)**:
  - Restored the 740px Golden Reading Spine borderless folio download list, matched warm-paper/warm-charcoal palette with `/`, synced `stoa-lang` & `ranui/theme` across routes, and kept full zero-JS SSR + JSON-LD + `/llms.txt` + `/releases.json`.
- **Transparent Favicons & SHA-256 Cache-Busting**:
  - Preserved transparent vector `favicon.svg` + transparent RGBA `favicon.png` (zero white square in browser tabs) and `?v=<hash>` cache-busting on all static bundles.

## Verification

- `cd site && bun run deploy` succeeded (`stoa.chaxus.com`).
- Live verified `/` and `/download` in Chrome DevTools MCP with zero console errors.
- `bun scripts/verify-quality.ts`, `nsh check`, and `nsh test` all passed.
