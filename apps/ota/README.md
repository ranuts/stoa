# `stoa-ota` (`apps/ota`)

Dedicated Cloudflare Worker static asset feed serving signed `.nshpkg` OTA updates and binary delta patches at **`https://stoa.chaxus.com/ota/*`** (tagged with response header `x-stoa-feed: ota`).

## Why a Separate Worker?

Decoupling `apps/ota` from `apps/site` guarantees:
1. Deploying website updates to `stoa.chaxus.com` can never wipe or roll back live OTA packages.
2. Publishing a code-only OTA update takes ~20 seconds without rebuilding the marketing site or 5-platform native installers.

## Files

- `wrangler.jsonc` — Worker route `stoa.chaxus.com/ota/*` serving `./dist`.
- `_headers` — Cache-control (`no-store` on `latest.json*`, immutable on versioned `.nshpkg`/`.nshpatch`) and `x-stoa-feed: ota` verification header.
- `dist/` — Gitignored build output populated by `scripts/publish-ota.ts` (includes `latest.json`, `latest.json.sig`, the latest `.nshpkg`, plus the prior two builds and `.nshpatch` delta files).

## Commands (Run from Repository Root)

```bash
# Inspect live feed status, build number, delta count, and Worker takeover
bun run ota:status

# Sign and publish the next OTA build from clean main (requires ~/.stoa-keys)
bun run ota

# Trigger GitHub Actions OTA workflow manually
bun run ota:ci
```
