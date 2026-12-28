# `stoa-web` (`apps/site`)

Static homepage and cross-platform download portal for **[stoa.chaxus.com](https://stoa.chaxus.com)**, built with `ranui`, `@alixex/ranview`, `ranuts`, and `ranlexer` and deployed on Cloudflare Workers Static Assets.

## Structure

- `src/` — Bilingual (`en` / `zh-CN`) static page renderers, platform download matrix (macOS, Windows, Linux, Android, iOS), SEO/GEO metadata, and client-side enhancements.
- `scripts/build.ts` — Static site builder outputting production assets into `apps/site/dist/`.
- `public/` — Transparent icons, `_headers`, `_redirects`, and static assets.
- `wrangler.jsonc` — Cloudflare Workers Static Assets deployment config (`stoa.chaxus.com`).

## Commands

```bash
cd apps/site
bun install
bun run typecheck
bun run test
bun run build
bun run deploy
```

> Note: The `/ota/*` path on `stoa.chaxus.com` is served by the independent `apps/ota` Worker (`stoa-ota`) with higher route specificity so website deploys never overwrite signed OTA packages.
