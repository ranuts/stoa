# Fix OTA Manifest Signing Working Directory

- **Date**: 2026-12-28
- **Scope**: `scripts/publish-ota.ts`

## Summary

After migrating the native app to `apps/stoa/` in the Plan B monorepo restructuring, `scripts/publish-ota.ts` passed `appDir` to `nsh publish` but still invoked `nsh update-manifest` from the repository root, causing `nsh update-manifest` to fail to locate `apps/stoa/nsh.json` and `apps/stoa/App.tsx`.

## Changes

- Updated `scripts/publish-ota.ts` to run `nsh update-manifest` with `cwd = appDir` (`apps/stoa`).

## Verification

- `bun scripts/verify-quality.ts`
- `bun run ota` (signed and published `v0.1.5 #11` to `https://stoa.chaxus.com/ota/latest.json`)
- `bun run ota:status`
