# Full-App UI/UX Craft Elevation, Overlay Z-Index/Escape Unification & 7-Tab Settings IA

**Date:** 2026-12-25

## Highlights

1. **Core Chat Dark-Mode Elevation, Icon Semantics & Responsive Craft**
   - Fixed Dark Mode elevation collapses: `Sidebar` active thread now uses `bg-sidebar-accent` (matching `Scheduled` nav) with macOS-only `pt-10` traffic-light clearance and `border-sidebar-border` footer divider; all `ComposerPopovers` switched from `bg-card` to `bg-popover` with explicit `z-30` and scrollable `@`/`/` lists; `Composer` voice recording controls elevated to `bg-secondary` and disabled Send button strictly gated.
   - Added dedicated Lucide `quote.svg` icon (`Icon.tsx`) for Quote Reply in `MessageList.tsx` (eliminating `pen-line` icon overload), added `flex-wrap` + `group-focus-within:opacity-100` to assistant footers, fixed active Sources pill contrast, added session hydration skeleton, and aligned mobile horizontal padding (`px-4`).
   - Refined `TurnProcessView.tsx` (collapsible while running, removed full-width `active:scale-95` shrinkage, `compact` `text-sm` reasoning blocks via `MarkdownBlocks.tsx` with `cleanup()` timer disposal and `border-border/70` code cards), unified `ToolActivityTimeline.tsx` status dot semantics (`bg-accent` running / `bg-emerald-500` done / `bg-destructive` error) with scrollable `Input` preview, centered `WelcomeStage.tsx` in a responsive `<Scroll>`, and unified `TopBar.tsx` mobile touch targets to `40px` (`w-10 h-10`).

2. **Overlay Z-Index Ladder, Single-Source Escape Handling & Modal Bug Fixes**
   - Established a strict Z-Index hierarchy (`FileDrop 40 < Sheet/RemoteScreen 50-60 < CommandPalette 70 < CompareModal 80 < NotificationCenter 90 < Blocking HITL 100 < Toast 110`) and moved desktop Toast to `bottom-5 right-5` to eliminate overlap with Notification Center.
   - Consolidated all Escape handling into `dismissTopOverlayOrAbort` (`src/controllers/shortcuts.ts` + `App.tsx`), removing duplicate `keymap.bind("escape")` handlers from `NotificationCenterModal` and `RemoteScreenModal`.
   - Removed production `"Test"` button from `NotificationCenterModal` header and added mobile drag handle pill.
   - Fixed `CompareModal` Escape stream leak (`effect` aborts active streams on close) and clean `AbortError` handling on Stop (preserving streamed content & Adopt Reply).
   - Made `ApprovalModal` detail preview `selectable`, added scrollable overflow protection to `AskUserModal`, added 2-step delete confirmation to `ScheduledPage`, memoized `CommandPalette` search with `computed()` + dynamic `max-h-96` + platform-aware shortcuts, and fixed `SourcesDrawer` / `DeviceSwitcherSheet` mobile token contrast.

3. **Clean 7-Tab Settings IA & Token Unification**
   - Split the overloaded `PrivacyTab` into focused **Privacy & Access** (Agent permission policy + macOS permissions), **Network & Sync** (`NetworkTab.tsx`: Local AI Gateway, 5G Self-Hosted Relay, QR Pairing & Multi-Desktop), and **Runtime & Storage** (`AdvancedTab.tsx` + `StorageCard.tsx`).
   - Updated `SETTINGS_SEARCH_INDEX` in `EngineDrawer.tsx` (fixed stale `Auto-Route` & `Permissions` entries, added `Network & Sync` and `Storage & Backup` entries, and added `modelsSubTab` deep-linking).
   - Adopted `SettingsPageHeader` and `ConfirmActionButton` in `ConnectorsTab.tsx`, refined `FormRow` active pills in `shared.tsx`, fixed `bg-destructive` + `text-destructive-foreground` + busy guard in `ModelsTab.tsx`, and replaced hardcoded hex status colors across `AdvancedTab`, `CliBackendsCard`, and `PermissionsCard` with standard Tailwind tokens.

## Verification

- `bun scripts/verify-quality.ts`: **11/11** checks passed (675/675 locale parity, 0 type escapes, 0 Tailwind JIT tokens, valid embedded gateway syntax).
- `bun scripts/test-gateway-e2e.ts`: passed.
- `nsh check`: 0 TypeScript errors.
- `nsh test`: **76/76** tests passed.
- `nsh build`: built cleanly.
