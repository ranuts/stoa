# 2027-01-02 — macOS 26 Liquid Glass Shell & Pixel-Aligned Desktop Workbench

## Highlights

- **Native Liquid Glass & System Vibrancy (`nsh 0.12.0`)**:
  - Unlocked `<Window backdrop="sidebar">` native vibrancy on macOS and Windows 11 by switching the desktop root shell from opaque `bg-background` to a contrast-safe translucent glass shell (`desktopShellClass`), letting wallpaper depth refract gently behind the sidebar and top chrome while preserving crisp solid reading surfaces inside elevated cards.
  - Added typed `apps/stoa/src/components/ui/glass.ts` presets using `nsh 0.12.0`'s native Apple Liquid Glass (`glassEffect: "regular"` / `"regular interactive"`) paired with `backdropFilter: "blur(...)"` fallback across floating popovers (`Popover`), context menus (`ActionMenu`), desktop `NotificationCenterModal`, `TaskPage` scroll-to-bottom pill, and `SimulatorTab` floating AI status pill.
- **Unified 44px (`h-11`) Top Chrome & Traffic-Light Alignment**:
  - Standardized desktop `<Window titleBar={{ style: "hidden", height: 44 }}>` across both the main window and `QuickAsk`, aligning macOS traffic lights (`y = 22px` centerline) with every header control across all three columns (`TaskSidebar`, `TaskWorkbench`, `WorkspacePanel`, `SourcesDrawer`, and `EngineDrawer`).
  - Added `desktop={{ windowDrag: true }}` across every column's `h-11` top bar so users can drag or double-click-maximize anywhere on empty chrome space while keeping all controls clickable.
  - Moved the sidebar collapse (`panel-left`) and new task (`plus`) buttons into the sidebar's `h-11` top bar right next to the macOS traffic lights (Claude Desktop / macOS 26 HIG pattern), so the sidebar Search pill starts at exact `y = 44px` — razor-flush with the top edge of both floating workspace cards.
- **Floating Elevated Canvas Cards & Symmetrical Bottom Alignment**:
  - Framed the main chat column (`TaskWorkbench`), right dock (`WorkspacePanel` + `SimulatorTab`), `SourcesDrawer`, and desktop `EngineDrawer` content pane as matching elevated `rounded-2xl` floating cards (`y = 44px` to `windowHeight - 8px`, symmetrical `8px` gutters), aligning left sidebar footer, main canvas bottom, and right dock bottom on the exact same baseline.
  - Aligned `Composer` left control axis and added active-state highlights on desktop header dock/notification toggles.

## Affected Files

- `apps/stoa/src/components/ui/glass.ts` (new)
- `apps/stoa/App.tsx`
- `apps/stoa/src/components/task/TaskSidebar.tsx`
- `apps/stoa/src/components/task/TaskWorkbench.tsx`
- `apps/stoa/src/components/task/TaskTitle.tsx`
- `apps/stoa/src/components/task/TaskPage.tsx`
- `apps/stoa/src/components/WorkspacePanel.tsx`
- `apps/stoa/src/components/workspace/SimulatorTab.tsx`
- `apps/stoa/src/components/SourcesDrawer.tsx`
- `apps/stoa/src/components/EngineDrawer.tsx`
- `apps/stoa/src/components/Composer.tsx`
- `apps/stoa/src/components/ui/Popover.tsx`
- `apps/stoa/src/components/ui/ActionMenu.tsx`
- `apps/stoa/src/components/NotificationCenterModal.tsx`
- `apps/stoa/src/QuickAsk.tsx`

## Verification

- `bun run verify:all` (12/12 checks passed: repository rules, zero Tailwind arbitrary values, zero TypeScript type escapes, contrast tests, all app/package/gateway/relay/site test suites).
