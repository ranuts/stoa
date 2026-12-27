# 2026-12-27 — Easier OTA Publishing Shortcuts, `[ota]` Auto-Trigger & Client Foreground Update UX

## Highlights

- **Publish-side shortcuts (`package.json`, `scripts/publish-ota.ts`, `.github/workflows/publish-ota.yml`, `docs/publish-app-updates.md`)**:
  - Added `bun run ota` (local sign + deploy), `bun run ota:ci` (trigger GitHub workflow), and `bun run ota:status` (`--status` mode inspecting live `latest.json`, `x-stoa-feed: ota` Worker takeover, delta count, and `nsh.json` build comparison).
  - Enabled optional automatic OTA publishing when pushing commits to `main` whose message includes `[ota]`, while keeping manual `workflow_dispatch` unchanged.
- **Client-side foreground & periodic OTA checks + persistent Ready pill (`src/ota-updater.ts`, `App.tsx`, `src/components/task/TaskSidebar.tsx`, `src/components/task/TaskWorkbench.tsx`, `src/components/Sidebar.tsx`)**:
  - Added `shouldCheckOtaOnResume()` and `checkOtaIfStale()` to run throttled silent OTA checks when the app returns to the foreground (`lifecycle() === "active"`, ≥5 min cooldown) plus an hourly background check.
  - Surfaced a persistent, non-intrusive **Restart to update** (`#build`) pill in Desktop `TaskSidebar` (and top header when sidebar is collapsed) and a Mobile drawer banner + menu dot when an OTA package is downloaded and ready.
- **Remote Screen double-buffer hardening (`src/components/RemoteScreenModal.tsx`, `src/remote-client.test.ts`)**:
  - Merged `latestSlot`-gated double-buffering, `batch()` state updates, `handleWakeAndRetry()` timer cleanup, and behavioral `isBlackBmpBytes` unit tests onto `main`.

## Verification

- `bun scripts/verify-quality.ts`: passed
- `bun run test:e2e`: passed
- `nsh check`: 0 errors
- `nsh test`: passed
