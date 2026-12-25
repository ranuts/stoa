# 2026-12-25 — Desktop & Mobile UI/UX Craft Overhaul

## Highlights

Comprehensive cross-platform UI/UX and interaction design pass across all Desktop workbench views, Settings, Modals, QuickAsk, and Mobile (iOS / Android 375px–430px) screens:

### 1. Overlay Layering, Global `Escape` & Modal Craft
- **Explicit Z-Index Scale**: Fixed `CommandPalette` (`zIndex: 80`), `CompareModal` (`zIndex: 90`), and HITL modals (`ApprovalModal`, `AskUserModal`, `WebSetupModal` at `zIndex: 100`) so they never render behind Full-Window Settings (`EngineDrawer: 60`).
- **Light Mode High-Risk Icon Contrast (`ApprovalModal.tsx`, `Icon.tsx`)**: Added `"destructive"` icon tone and wrapped the high-risk approval icon in a solid `bg-destructive` badge so it remains crisp in Light Mode.
- **Unified `Escape` & `CompareModal` Fixes (`shortcuts.ts`, `CompareModal.tsx`, `CommandPalette.tsx`, `AskUserModal.tsx`, `WebSetupModal.tsx`)**:
  - Removed duplicate local `escape` bindings across child modals and registered `compareModalPrompt` in `dismissTopOverlayOrAbort()`.
  - Fixed `CompareModal` input snap-back bug (now clearable), reset panes cleanly on reopen, added single-model hint, and added `Model A | Model B` tab switcher for 375px mobile viewports.
  - Added visible `Cancel (Esc)` button, stable `key` on `<Each>`, and empty-input disabled styling to `AskUserModal`; localized `CommandPalette` footer and reset `selectedIdx` on clear; added `safeArea()` + `keyboardFrame()` avoidance to all 4 modals.

### 2. Mobile (iOS / Android) Safe-Area, Touch Ergonomics & Remote Control
- **Native Safe-Area & Keyboard Avoidance (`App.tsx`, `TopBar.tsx`, `Sidebar.tsx`, `EngineDrawer.tsx`)**: Removed conflicting `env(safe-area-inset-*)` and hardcoded `pt-11`/`pt-12` offsets in favor of `safeArea()` + `keyboardFrame().height`, ensuring zero Dynamic Island clipping or keyboard occlusion.
- **Mobile Sidebar Auto-Close & Thread Action Sheet (`App.tsx`, `Sidebar.tsx`)**: Mobile drawer (`w-[272px] max-w-[80%]`) now auto-closes on navigation, scales rows to `h-11`, hides desktop `⌘` hints, and opens a native-style bottom Action Sheet (Rename / Pin / Export / Delete) when tapping `···`.
- **Touch-Friendly Surfaces (`SourcesDrawer.tsx`, `DeviceSwitcherSheet.tsx`, `MessageList.tsx`, `TopBar.tsx`, `RemoteScreenModal.tsx`)**:
  - Rendered `SourcesDrawer` as a mobile bottom sheet (`max-h-[75%]`) with grabber pill instead of crushing 375px chat to 87px.
  - Added grabber pill, `<Scroll class="max-h-72">`, and `numberOfLines: 1` to `DeviceSwitcherSheet`.
  - Scaled mobile touch targets to 36–40px across `TopBar`, `Composer`, `MessageList`, and `RemoteScreenModal`; kept historical `MessageList` action bars visible on touchscreens.
  - Upgraded `RemoteScreenModal`: moved `Scroll ↑/↓` to the bottom quick bar to declutter the header, debounced single-click (220ms) to fix triple-click on double-tap, and hid the gesture hint when the soft keyboard is open.

### 3. Desktop Workbench, Chat Flow, Workspace & QuickAsk Polish
- **Chat & Process Clarity (`TurnProcessView.tsx`, `ToolActivityTimeline.tsx`, `MessageList.tsx`, `MarkdownBlocks.tsx`)**:
  - Collapsed reasoning-only turns into 1-click disclosure (eliminating double-nested clicks) and removed duplicate live elapsed timers.
  - Separated `Undo` from the `ToolActivityTimeline` row click handler and wrapped expanded tool output in `<Scroll class="max-h-48">` with truncation notice.
  - Centered `MessageList` Jump-to-Bottom on the reading axis, copied stripped `liveContent()`, added `autoFocus` and `pen-line` icon to inline edit, and forwarded `onOpenWorkspaceFile` in Markdown headings/quotes with aligned ordered list markers.
- **Composer, WelcomeStage & Toast (`Composer.tsx`, `ComposerPopovers.tsx`, `WelcomeStage.tsx`, `App.tsx`)**:
  - Constrained model pill width with `numberOfLines: 1`, added dual Stop + Queue/Send buttons when typing mid-generation, added `<Tooltip>` to context occupancy pill (and hid it when ≥75% banner shows), used mono font for voice recording timer, and forced `ComposerPopovers` upward when the mobile keyboard is open.
  - Removed duplicate ready-state badge from `WelcomeStage`; capped floating Toast at `max-w-sm` and lifted it above the mobile keyboard.
- **Workspace, ScheduledPage & QuickAsk (`WorkspacePanel.tsx`, `ScheduledPage.tsx`, `QuickAsk.tsx`)**:
  - Split `WorkspacePanel` Artifact header into 2 rows for 320px docks, moved dock width toggle to the top tab bar, muted inactive tab labels, and added `<Each>` keys.
  - Wired visible `← Back to Chat` button in `ScheduledPage`, hid chat chrome in `TopBar` during `scheduled` view, added `autoFocus` + disabled Save state + `<Each>` keys.
  - Upgraded `QuickAsk` to render selectable `MarkdownBlocks`, show a live `Thinking…` indicator before first token, and mute Send when empty.
- **Settings Polish (`EngineDrawer.tsx`, `ConnectorsTab.tsx`, `GeneralTab.tsx`, `MemoryTab.tsx`, `PrivacyTab.tsx`, `shared.tsx`)**:
  - Added `↑`/`↓` keyboard navigation for Settings search, aligned `ConnectorsTab` header and wrapped MCP removal in `ConfirmActionButton` (with `cleanup()` timer teardown), hid desktop-only `ShortcutsCard` on mobile, stacked `MemoryTab` custom skill inputs on mobile, and truncated long paired device names in `PrivacyTab`.

## Verification

- `node scripts/verify-quality.mjs` — PASS (locale parity, version parity, zero legacy imports, zero type escapes, changelog parity).
- `nsh check` — PASS (zero TypeScript errors).
- `nsh test` — PASS (`48/48` tests passing).
- `nsh build` & `bash scripts/package-macos.sh` — PASS (`Stoa.app` packaged and launched).
