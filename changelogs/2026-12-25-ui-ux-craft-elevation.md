# 2026-12-25 · Frontend UI/UX Craft Elevation

## Highlights

- **Iconography, Compact Titlebar & Visual Separation (`assets/icons/`, `Icon.tsx`, `TopBar.tsx`, `Sidebar.tsx`, `App.tsx`)**:
  - Added 6 monochrome Lucide icons (`clock`, `shield`, `lock`, `zap`, `volume-2`, `share`) to eliminate mismatched metaphors (`Scheduled` now uses `clock`, `Export` uses `share`, `Speak` uses `volume-2`).
  - Integrated `TopBar` into the compact 40px macOS titlebar zone with conditional traffic-light clearance (`pl-[78px]` when sidebar is collapsed), reclaiming ~36px of vertical reading height; added hover edit cue on thread title and surfaced the Right Dock toggle whenever an artifact or deliverable exists.
  - Applied `border-sidebar-border` hairlines to both the left `Sidebar` and right `Sources` column for crisp light-mode surface separation, reclaimed 24px of thread title width on unhovered rows by mounting `···` only on hover/active, and moved the floating Toast to `bottom-20 right-6` with click-to-dismiss.
- **Editorial Reading Typography & Message Actions (`MarkdownBlocks.tsx`, `MessageList.tsx`)**:
  - Upgraded assistant prose from `14px/28px` to `15px/25px` (1.66× ratio), added true italic styling, gave inline code a subtle rounded pill (`bg-secondary/90`), wrapped Markdown tables in horizontal `<Scroll>` with `min-w-[110px]` columns, enabled live diff coloring during streaming, and added a clickable bottom expand bar for folded code blocks.
  - Decluttered message footers into uniform `26×26px` icon buttons with `<Tooltip>` labels (`Copy`, `Regenerate`, `Edit & branch`, `Speak`), preserving pills for `Sources` and `< 1/2 >` version switching.
- **Composer Ergonomics & WelcomeStage Onboarding (`Composer.tsx`, `ComposerPopovers.tsx`, `WelcomeStage.tsx`)**:
  - Upgraded pending image attachments to `48×48` rounded-xl thumbnails with corner remove badges, raised composer `max-h-36` → `max-h-56`, added semantic permission icons (`shield`/`lock`/`zap`), switched `Think` and `Web` toggles to compact icon-only when inactive (removing duplicates from the `+` menu), and added `Esc · ↵` hints on the voice recording bar.
  - Surfaced `welcomeSubtitle` and an ambient **Model Readiness / First-Run Onboarding Pill** on `WelcomeStage` with `z-20` composer layering over starter chips.
- **Agent Timeline, Approval Modal & Workspace/Artifact Fixes (`TurnProcessView.tsx`, `ToolActivityTimeline.tsx`, `ApprovalModal.tsx`, `WorkspacePanel.tsx`)**:
  - Enabled the live streaming status header in `TurnProcessView` (pulsing dot + phase label + elapsed timer) and constrained expanded reasoning inside a `max-h-[320px]` scroll box.
  - Added per-step status dots (`running`/`done`/`error`) and structured `Input` + `Output` (with 1-click Copy) inside `ToolActivityTimeline`.
  - Upgraded `ApprovalModal` with scrollable detail preview, human-readable `edit_file` diff formatting, tool-aware icons, high-risk destructive styling, and `Esc` / `⌘↵` keyboard shortcuts.
  - Fixed `WorkspacePanel` Artifact version switching so Preview, Copy, Save, and Open-in-Browser all use `activeArtifactContent()`, upgraded version navigation to `< vN/M >`, and added a wide-dock (`320px` ⇄ `520px`) toggle.
- **CommandPalette, CompareModal & EngineDrawer Polish (`CommandPalette.tsx`, `CompareModal.tsx`, `EngineDrawer.tsx`, `GeneralTab.tsx`)**:
  - Enabled fuzzy filtering of Quick Actions alongside threads in `CommandPalette`, bound `Esc`, and added a bottom keyboard hint bar.
  - Upgraded `CompareModal` to render outputs with `<MarkdownBlocks>`, show `Local`/`Cloud` badges, and switch `Run` → `Stop` during streaming.
  - Added `Esc` dismissal to `EngineDrawer` and replaced the hardcoded `Stoa v0.1.3` label in `GeneralTab` with dynamic `package.json` version.
