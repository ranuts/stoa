# 2027-01-02 — Liquid Glass 2.0, Multi-Tab & Workspace Sidebar, Resizable Panes, Status Strip, Integrated Terminal, Live Web Preview & Multi-Window

## Highlights

- **True macOS 27 Liquid Glass 2.0 & Native Spring Motion**:
  - Switched the macOS desktop outer shell in `apps/stoa/src/components/ui/glass.ts` from `bg-sidebar/45` to `bg-transparent` so `<Window backdrop="sidebar" />` native vibrancy refracts wallpaper color cleanly with zero milky wash.
  - Replaced heavy `/85` opaque backgrounds on `Popover`, `ActionMenu`, `NotificationCenterModal`, `TaskPage` scroll-to-bottom FAB, and `SimulatorTab` AI pill with translucent Liquid Glass surfaces (`GLASS_POPOVER_STYLE` / `GLASS_PILL_STYLE` + `glassPopoverSurfaceClass` / `glassClusterClass`) so macOS 27 `regular interactive` press swell and specular edge highlights shine clearly.
  - Grouped top-bar chrome buttons across `TaskSidebar`, `TaskWorkbench`, `WorkspacePanel`, `SourcesDrawer`, and `EngineDrawer` into Liquid Glass pill clusters with luminous glass-rimmed floating content cards (`glassCanvasCardClass` / `glassDockCardClass`) and native `spring(360, 32)` physics transitions.
- **Workspace-Grouped Sidebar & Top-Bar Multi-Session Tabs**:
  - Added `groupSessionsByWorkspace()` in `apps/stoa/src/task-state.ts` and collapsible project/folder grouping in `TaskSidebar` with per-workspace quick `+` task creation and a 1-click flat/grouped toggle.
  - Added multi-session Liquid Glass tabs in `TaskWorkbench`'s `h-11` top bar (`openTabIds`, status dots, double-click rename, close tab, `+` new tab, and `⌘1`–`⌘6` instant switching).
- **Drag-to-Resize Split Panes & Minimalist Bottom Status Strip**:
  - Added `col-resize` drag handles for both Left Sidebar (`196–360px`) and Right Dock (`320–680px`) with full-window pointer capture and double-click reset to default widths.
  - Added `StatusStrip.tsx` (`h-7`) anchored cleanly below the floating cards showing live cached Git branch + dirty count (`git-summary.ts`), discovered local dev ports, integrated Terminal launcher, live Context Token progress meter (click to compact), running task / booted Simulator status, engine status, and `+ Window` button.
- **Integrated Workspace Terminal, Live Local Web Preview & Multi-Window**:
  - Added `TerminalTab.tsx` (`⌘J`) to the Right Dock: live streaming shell output via `/usr/bin/env sh -c` / `cmd.exe`, cancellation (`Stop`), command history (`↑`/`↓`), quick presets (`git status -sb`, `bun test`, `ls -la`), and one-click "Ask Stoa" to send command output straight to chat.
  - Added `WebPreviewTab.tsx` to the Right Dock (plus `localhost` / `127.0.0.1` / `*.localhost` `webview` capability in `nsh.json`): auto-discovers running dev servers, enforces loopback-only URL validation, offers Desktop/Tablet/Mobile viewport switching, reload, Browser/Simulator launch, and graceful fallback; added Desktop/Tablet/Mobile viewport toggles to `Artifact` preview as well.
  - Added native secondary desktop windows (`SecondaryChatWindow.tsx`, `⌘⇧N`) sharing live reactive `AppStore` state without duplicating background controllers.

## Affected Files

- `apps/stoa/src/components/ui/glass.ts`
- `apps/stoa/src/git-summary.ts` (new)
- `apps/stoa/src/components/workspace/TerminalTab.tsx` (new)
- `apps/stoa/src/components/workspace/WebPreviewTab.tsx` (new)
- `apps/stoa/src/components/task/StatusStrip.tsx` (new)
- `apps/stoa/src/components/task/SecondaryChatWindow.tsx` (new)
- `apps/stoa/src/desktop-shell.test.ts` (new)
- `apps/stoa/src/task-state.ts`
- `apps/stoa/src/components/WorkspacePanel.tsx`
- `apps/stoa/src/components/task/TaskSidebar.tsx`
- `apps/stoa/src/components/task/TaskWorkbench.tsx`
- `apps/stoa/src/components/task/TaskPage.tsx`
- `apps/stoa/src/components/SourcesDrawer.tsx`
- `apps/stoa/src/components/EngineDrawer.tsx`
- `apps/stoa/src/components/ui/Popover.tsx`
- `apps/stoa/src/components/ui/ActionMenu.tsx`
- `apps/stoa/src/components/NotificationCenterModal.tsx`
- `apps/stoa/src/components/workspace/SimulatorTab.tsx`
- `apps/stoa/src/controllers/shortcuts.ts`
- `apps/stoa/App.tsx`
- `apps/stoa/nsh.json`
- `apps/stoa/locales/en.json`
- `apps/stoa/locales/zh-CN.json`

## Verification

- `bun run verify:all` (12/12 checks passed, including new `desktop-shell.test.ts` unit tests, locale parity, zero Tailwind JIT syntax, zero type escapes, and full app/package/gateway suites).
