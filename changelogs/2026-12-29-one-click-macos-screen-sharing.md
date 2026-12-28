# 2026-12-29 — One-Click macOS Screen Sharing Enable & Live Status

## Summary
- Streamlined macOS Lock-Screen Unlock setup in **Settings → Phone & API** so users no longer have to hunt through macOS System Settings manually.

## Changes
- **`apps/stoa/src/components/settings/NetworkTab.tsx` & `apps/stoa/locales/{en,zh-CN}.json`**:
  - Added live `launchctl print system/com.apple.screensharing` status detection (green ready indicator when both Screen Sharing and Keychain password are set, amber when one step remains).
  - Added a 1-click **Turn on Screen Sharing** button using macOS native administrator/Touch ID prompt (`osascript` + `launchctl enable/bootstrap`), alongside the fallback **Open Sharing Settings** button and a **Recheck** trigger.
  - Auto-selected the current Mac username by default and tucked the username override behind a subtle **Change user** toggle so setup is reduced to: click once → enter password → save.
