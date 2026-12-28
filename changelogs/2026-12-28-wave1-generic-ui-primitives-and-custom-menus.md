# 2026-12-28 — Wave 1: Generic UI Primitives, Custom Action Menus, & Cross-Platform Helpers

## Highlights

- **Shared UI Primitives (`apps/stoa/src/components/ui/`)**:
  - Added centralized `Z_LAYER` constants (`POPOVER`, `DRAWER`, `PALETTE`, `MODAL`, `SHEET`, `TOAST`) and `isSwipeDownDismiss()` in `layers.ts`.
  - Added reusable `<Popover>`, `<SegmentedControl<T>>`, `<BottomSheet>`, `<OverlayModal>`, and global `<ActionMenuHost>` (`openActionMenu` / `closeActionMenu` / `isActionMenuOpen`).
- **Zero Native OS Popup Menus**:
  - Replaced all remaining native OS popup menus (`TurnView.tsx`, `TaskWorkbench.tsx`, `MessageList.tsx`) and inline session action sheet (`Sidebar.tsx`) with custom `<ActionMenu>` (edge-clamped popover on desktop, swipeable `<BottomSheet>` on mobile) while keeping macOS OS menu bar / Dock / Tray intact.
- **Single Mutually Exclusive `activePopover` State**:
  - Collapsed 4 boolean popover flags (`plusMenuOpen`, `modelMenuOpen`, `permMenuOpen`, `controlsMenuOpen`) in `useAppStore.ts` into a single `activePopover = signal<ComposerPopoverId | null>(null)` with `openPopover`, `togglePopover`, and `closePopover`, eliminating simultaneous-open drift bugs.
  - Deduplicated Auto-Route toggle card and Thinking Effort / Permission `<SegmentedControl>` bars across desktop and mobile popovers and Settings rows.
- **Unified Overlays & Cross-Platform UI Helpers**:
  - Migrated `WorkSheet`, `RemoteModelSheet`, `SourcesDrawer`, `NotificationCenterModal`, `AskSheet`, `WebSetupModal`, `PairLinkModal`, `CommandPalette`, and `ModalHost` to `<BottomSheet>` / `<OverlayModal>` + `Z_LAYER`.
  - Added `formatShortcut`, `formatEnvCommand`, and `openInSystemApp` in `apps/stoa/src/platform.ts`, fixing `Ctrl+Backspace` rendering on Windows/Linux, PowerShell env-prefixed CLI snippets in `NetworkTab`, and Windows/Linux workspace folder/terminal/editor actions in `WorkspacePanel`.

## Affected Files

- `apps/stoa/src/components/ui/{layers.ts,Popover.tsx,SegmentedControl.tsx,BottomSheet.tsx,OverlayModal.tsx,ActionMenu.tsx}`
- `apps/stoa/src/store/useAppStore.ts`, `apps/stoa/src/controllers/shortcuts.ts`, `apps/stoa/src/platform.ts`
- `apps/stoa/App.tsx`, `apps/stoa/src/queue-bar.fixture.tsx`
- `apps/stoa/src/components/{Composer,ComposerPopovers,MessageList,ModalHost,Sidebar,WorkspacePanel,WorkSheet,RemoteModelSheet,SourcesDrawer,NotificationCenterModal,AskSheet,WebSetupModal,PairLinkModal,CommandPalette}.tsx`
- `apps/stoa/src/components/task/{TaskWorkbench,TurnView}.tsx`
- `apps/stoa/src/components/settings/{shared,NetworkTab,ShortcutsCard}.tsx`
- `apps/stoa/src/ui-primitives.test.ts`

## Verification

- `rg "Menu\.popup|AlertDialog\.show" apps/stoa/src/` → 0 matches
- `bun scripts/verify-quality.ts` → 12/12 checks passed
- `bun run typecheck:packages && bun run typecheck:apps && bun run check` → 0 errors
- `bun run test:packages && bun run test:relay && (cd apps/site && bun run test && bun run build) && bun run eval:harness && bun run test && bun run build` → all green
