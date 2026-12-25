# Native `.nshpkg` OTA Hot-Updates via Cloudflare (`stoa.chaxus.com/ota/`)

**Date:** 2026-12-25

## Highlights

- **Signed `.nshpkg` OTA Infrastructure (`nsh.json`, `scripts/publish-ota.ts`, `site/scripts/build.ts`)**:
  - Configured `nsh.json` `"updater"` with the Cloudflare OTA manifest URL (`https://stoa.chaxus.com/ota/latest.json`), manifest verification `publicKey`, and trusted `updater.packages.roots` root public key (private keys stored strictly offline in `~/.stoa-keys/`, never committed).
  - Created `scripts/publish-ota.ts` (100% Bun + TypeScript) to bump `build`, sign `.nshpkg` (`nsh publish`), generate signed `latest.json` with automatic binary delta patches (`nsh update-manifest --previous-package`), and deploy to Cloudflare Workers (`stoa.chaxus.com/ota/`).
  - Updated `site/scripts/build.ts` to copy `site/public/ota/` into `site/dist/ota/` and gitignored `site/public/ota/` binaries.
- **In-App Background & Manual Hot-Update UX (`src/ota-updater.ts`, `App.tsx`, `src/components/SettingsHost.tsx`, `src/components/EngineDrawer.tsx`)**:
  - Added `checkAndDownloadOta()`, `applyDownloadedOta()`, and `getRunningBuildLabel()` using `nsh/updater` (`checkForPackage`, `downloadPackage`, `restartToPackage`, `runningPackage`, `shellInfo`).
  - Added quiet background OTA check 4 seconds after launch on both Desktop and Mobile, live download percentage in Desktop Settings footer & Mobile Settings card, 1-click **Restart to #build** on Desktop, and **Reopen to apply #build** on Mobile.

## Affected Files

- `nsh.json`
- `.gitignore`
- `src/ota-updater.ts`
- `src/components/EngineDrawer.tsx`
- `src/components/SettingsHost.tsx`
- `App.tsx`
- `scripts/publish-ota.ts`
- `site/scripts/build.ts`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: passed
- `nsh check`: passed
- `nsh test`: passed
- `bun scripts/publish-ota.ts --no-bump`: built, signed, and deployed live `https://stoa.chaxus.com/ota/latest.json`
- Rebuilt both `.nsh/out/Stoa.apk` and `/Applications/Stoa.app` with OTA updater roots embedded
