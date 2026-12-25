# Update Google Gemini CLI Presets to Gemini 3.x (`auto-gemini-3`, `gemini-3.1-pro`, `gemini-3.8-flash`)

**Date:** 2026-12-25

## Highlights

- Updated `gemini-cli` default model and preset list in `src/cloud-presets.ts` and `src/cli-backend.ts` from outdated Gemini 2.5-only defaults to current Gemini CLI v0.74+ models: `auto-gemini-3`, `gemini-3.1-pro`, `gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-3-pro`, `gemini-2.5-pro`, `gemini-2.5-flash`.
- Filtered unavailable models out of Desktop `ComposerPopovers.tsx` and Mobile `RemoteDesktopSnapshot.availableModels`:
  - Only downloaded or currently running Local GGUFs appear in the quick switcher (un-downloaded models stay in Settings → Models).
  - Tracked reactive `readyCliProviderIds` (`installed && authStatus === "ready"`) from `detectInstalledCliAgents()` on startup and in `CliBackendsCard.tsx` so unlogged-in CLIs never clutter Desktop or Mobile model pickers.
  - Compacted CLI provider badges (`Claude CLI`, `Codex CLI`, `Gemini CLI`) so long model names like `gemini-3.1-pro` are no longer truncated.
- Published signed OTA `#8` (`bun scripts/publish-ota.ts`) with binary delta patches to `https://stoa.chaxus.com/ota/`.

## Affected Files

- `src/cloud-presets.ts`
- `src/cli-backend.ts`

## Verification

- `bun scripts/verify-quality.ts`: passed
- `nsh check` & `nsh test`: passed
- `bun scripts/publish-ota.ts`: deployed OTA `#8` + delta patches to Cloudflare
