# 2026-12-24 · Holistic Audit Fixes & Minimalist Flat App Icon

## Background
A holistic pre-release audit of `chaxus/stoa` caught four concrete gaps affecting packaged app portability, CI artifacts, tool-calling synthesis, and Dock/Finder presentation.

## Changes Made
1. **CI Artifact Path Fix (`.github/workflows/build-all.yml`)**: Added `.nsh/out/**` to `actions/upload-artifact` paths so GitHub Actions uploads the actual `nsh package` outputs instead of warning on empty `.nsh/dist/`.
2. **Self-Contained Local AI Gateway (`src/gateway.ts`)**: Embedded the zero-dependency HTTP proxy script inside `src/gateway.ts` and materialized it to `${process.dataDir}/stoa-gateway.mjs` on start, so packaged `Stoa.app` works cleanly from `/Applications/` or any fresh machine without the source repository.
3. **Complete 2-Turn Tool-Calling Loop & Idle Auto-Wakeup (`App.tsx`)**:
   - Restored the second `streamChat` round-trip with `role: "tool"` outputs so local/MCP tool results are synthesized into a grounded natural-language reply.
   - Tracked `idleUnloadedModelId` when Idle Auto-Unload frees RAM, automatically restarting the model and restoring its SSD KV slot on the next prompt.
4. **Minimalist Flat App Icon (`assets/icon.svg`, `assets/icon.png`, `nsh.json`)**: Designed a 1024×1024 flat geometric Stoa portico icon (deep matte obsidian-slate gradient, alabaster colonnade, luminous ice-blue core pillar) and wired `"icon": "assets/icon.png"` into `nsh.json`.

## Verification
- `nsh check`: 0 errors.
- `nsh test`: `9/9` passed.
- `nsh build` + `nsh package --target macos --sign -`: Packaged `.nsh/out/Stoa.app` with embedded icon and ad-hoc signature.
