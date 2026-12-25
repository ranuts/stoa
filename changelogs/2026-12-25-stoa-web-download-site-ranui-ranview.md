# Add `stoa.chaxus.com` Download Site (`ranui` + `ranview` + `ranuts`)

## Summary

Added the official Stoa download page (`site/`) built on our own `ranui` + `@alixex/ranview` + `ranuts` stack and deployed it to `https://stoa.chaxus.com` via Cloudflare Workers Static Assets, alongside publishing GitHub Release `v0.1.5` (`Stoa-macos.dmg`, `Stoa-android.apk`, `Stoa-ios.zip`).

## Highlights
- **Own-stack static download page** (`site/src/main.ts`, `site/public/index.html`, `site/package.json`):
  - Uses `ranui@1.0.1` (`ranui/style`, `r-button`, `r-card`, `r-theme-switch`, `r-state-dot`, `initTheme`), `@alixex/ranview@0.2.6` (`signal`, `computed`, `createRoot`, `For`, `View`), and `ranuts@0.5.8` (`formatBytes`, `fetchWithRetry`).
  - Auto-detects visitor OS (macOS, Windows, Linux, Android, iOS), switches EN/ZH live, fetches latest GitHub Release asset URLs & sizes dynamically, and includes 1-click Homebrew Cask copy.
- **Atlas-style Bun build & post-build verification** (`site/scripts/build.ts`, `site/wrangler.jsonc`):
  - Bundles `src/main.ts` into `site/dist/` with `Bun.build`, injects instant-paint SSR fallback HTML + OpenGraph/canonical tags, generates `robots.txt` and `sitemap.xml`, and runs post-build artifact verification before `wrangler deploy`.
- **`.gitignore`**: Added `.wrangler/` and `site/dist/` so generated artifacts stay out of git.

## Verification
- `cd site && bun run deploy` → live at `https://stoa.chaxus.com` (HTTP 200)
- `bun scripts/verify-quality.ts`
- `nsh check`
- `nsh test`
