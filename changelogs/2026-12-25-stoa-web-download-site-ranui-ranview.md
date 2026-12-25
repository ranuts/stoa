# Add `stoa.chaxus.com` Download Site (`ranui` + `ranview` + `ranuts`)

## Summary

Added the official Stoa download page (`site/`) built on our own `ranui` + `@alixex/ranview` + `ranuts` stack and deployed it to `https://stoa.chaxus.com` via Cloudflare Workers Static Assets, alongside publishing GitHub Release `v0.1.5` (`Stoa-macos.dmg`, `Stoa-android.apk`, `Stoa-ios.zip`).

## Highlights
- **Zen-Editorial architectural design** (`site/src/main.ts`, `site/src/content.ts`, `site/public/index.html`):
  - Built on `ranui@1.0.1` (`ranui/style`, `r-theme-switch`, `r-state-dot`, `initTheme`), `@alixex/ranview@0.2.6` (`signal`, `computed`, `createRoot`, `For`, `Show`, `View`), `ranuts@0.5.8` (`formatBytes`, `fetchWithRetry`), `@fontsource/newsreader` editorial serif, and bundled `maple-mono.woff2`.
  - Warm alabaster (`#faf9f6`) light canvas & architectural obsidian (`#0b0b0d`) dark canvas with 1px colonnade frame hairlines, macOS-chrome floating product stage switching live between `screenshot-light.png` & `screenshot-dark.png`, hairline architectural download matrix for all 5 platforms, 2-column Spec Sheet + FAQ, and 1-click Homebrew Cask copy.
- **Agent-friendly, SEO & GEO first-class support** (`site/scripts/build.ts`, `site/wrangler.jsonc`):
  - Pre-renders full zero-JS semantic HTML (`<h1>`, all 5 download links, specs, FAQ) into `dist/index.html` for crawlers & instant first paint.
  - Emits `SoftwareApplication` + `FAQPage` JSON-LD, OpenGraph/Twitter/canonical/`hreflang` metadata, `/llms.txt` (`llmstxt.org`), `/releases.json`, `/robots.txt`, and `/sitemap.xml`, verified by post-build artifact & schema checks before `wrangler deploy`.
- **`.gitignore`**: Added `.wrangler/` and `site/dist/` so generated artifacts stay out of git.

## Verification
- `cd site && bun run deploy` → live at `https://stoa.chaxus.com` (HTTP 200)
- `bun scripts/verify-quality.ts`
- `nsh check`
- `nsh test`
