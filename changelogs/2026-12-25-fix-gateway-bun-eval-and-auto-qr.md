# Fix Local Gateway Bun/NVM Spawn Capability Error & Auto-Show Pairing QR Code

**Date**: 2026-12-25  
**Scope**: `fix(gateway)`

## Root Cause

1. Starting the Local AI Gateway on hosts with `nvm` (`~/.nvm/versions/node/.../bin/node`) or `~/.bun/bin/bun` failed with `is not granted by capabilities.process.execute` because `nsh.json` only grants fixed system paths and `/usr/bin/env`.
2. Passing Node's `--input-type=module` flag to `bun` fails with unknown option (`bun -e` already executes ESM natively).

## Fixes

- **`src/gateway.ts`**: Detect Bun vs Node runtime (`-e` for Bun, `--input-type=module -e` for Node) and automatically wrap non-system runtime paths (like `~/.nvm/...` or `~/.bun/bin/bun`) through `/usr/bin/env` (granted in `nsh.json`).
- **`src/platform.ts`**: Prefer `/opt/homebrew/bin/bun`, `/usr/local/bin/bun`, `/usr/bin/bun` before `~/.bun/bin/bun`.
- **`src/components/settings/NetworkTab.tsx`**: Default `showQr` to `true` so the pairing QR code appears immediately once the Local AI Gateway is started.

## Verification

- `bun scripts/verify-quality.ts` — pass
- `bun scripts/test-gateway-e2e.ts` — pass
- `nsh check` & `nsh test` — pass (77/77 tests)
- `bash scripts/package-macos.sh` — rebuilt & relaunched `/Applications/Stoa.app`
