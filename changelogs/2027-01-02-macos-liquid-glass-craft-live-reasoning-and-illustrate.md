# macOS Liquid Glass Craft, Live Streaming Reasoning Peek & `/illustrate` Skill

## Summary

Restores true macOS 26/27 Liquid Glass outer vibrancy (`<Window backdrop="sidebar">` + interactive `GLASS_PILL_STYLE` chrome) framing a single razor-sharp Ranui Graphite reading sheet with zero nested cards, upgrades desktop and mobile micro-interactions across streaming reasoning, home stage, composer, copy confirmation, and inspector tabs, and adds the bundled `/illustrate` pure-SVG dual-theme artifact skill.

## Highlights

- **macOS Liquid Glass Outer Shell × Flat Ranui Inner Sheet**:
  - Restored transparent outer shell (`desktopShellClass("macos")`) in `glass.ts`, `TaskSidebar.tsx`, `TaskWorkbench.tsx`, `WorkspacePanel.tsx`, `SourcesDrawer.tsx`, `StatusStrip.tsx`, `EngineDrawer.tsx`, and `SecondaryChatWindow.tsx` so native `<Window backdrop="sidebar">` shines cleanly without milky wash.
  - Refined `glassCanvasCardClass("macos")` and `glassDockCardClass("macos")` with a crisp hairline edge (`border-border/85 dark:border-white/12 shadow-md`) so the floating Ranui reading/settings canvas stays razor-sharp over both light and dark wallpapers while keeping all inner content 100% flat (zero card-inside-card nesting).
  - Upgraded `WorkspacePanel.tsx` macOS header tabs to cohesive interactive Liquid Glass pills (`glassActiveRowClass` + `GLASS_PILL_STYLE`) matching `TaskWorkbench` multi-session tabs, raised translucent chrome text contrast (`text-foreground/70`), updated `StatusStrip.tsx` macOS hover wash to translucent glass, and upgraded `TaskPage.tsx` Jump-to-Latest FAB on macOS to interactive Liquid Glass.
- **Live Streaming Reasoning Peek & Micro-Interaction Craft**:
  - Exported shared `extractReasoningPeek` from `TurnProcessView.tsx` and wired 3-line progressive-opacity `ReasoningPeekLines` directly into `RunningSteps.tsx` so live thinking streams visibly while collapsed with zero layout jump.
  - Upgraded `HomeIntro.tsx` recent conversation cards with staggered `<Enter>` entrances, breathing `<LiveDot small />`, `4px` WCAG AA semantic status badges, `tabular-nums` timestamps, and tactile editorial starter rows (removing `-mx-1` negative horizontal margin).
  - Elevated desktop `Composer.tsx` surface (`bg-card shadow-xs` -> `border-foreground/30 shadow-sm`), attached `MOTION_SNAPPY_STYLE`, and replaced remaining `transition-all` declarations across `Composer.tsx`, `MarkdownBlocks.tsx`, `WorkspacePanel.tsx`, and `WelcomeStage.tsx`.
  - Added emerald checkmark copy feedback (`text-emerald-600 dark:text-emerald-400`) across `TurnView.tsx` (both assistant reply & user message copy) and `MarkdownBlocks.tsx` (code save/copy & table copy), made non-last settled reply action bars quiet-until-hover, and added `MOTION_SNAPPY_STYLE` + `shadow-xs` to `SegmentedControl.tsx`.
- **Bundled `/illustrate` Skill (`akira-atelier` Distillation)**:
  - Added `apps/stoa/skills/illustrate/SKILL.md` for pure-SVG dual-theme engraving (`specimen`) and paper headpiece (`impasto`) illustrations with variable-width `tone` linework, `>= 60%` whitespace, 4-point anti-sticker audit, and decisive first-pass execution.
  - Added decisive "act first on short prompts" rules to `visual-artifacts/SKILL.md` and `unslop-ui/SKILL.md`, synced all 7 bundled skills into `apps/stoa/src/bundled-skills.ts`, and extended `wave3-generalization.test.ts`.
  - Updated `DESIGN.md` Section 1 to document the unified macOS Liquid Glass Outer Shell × Flat Ranui Inner Sheet architecture.

## Affected Files

- `DESIGN.md`
- `apps/stoa/skills/illustrate/SKILL.md`
- `apps/stoa/skills/visual-artifacts/SKILL.md`
- `apps/stoa/skills/unslop-ui/SKILL.md`
- `apps/stoa/src/bundled-skills.ts`
- `apps/stoa/src/wave3-generalization.test.ts`
- `apps/stoa/src/components/ui/glass.ts`
- `apps/stoa/src/components/ui/SegmentedControl.tsx`
- `apps/stoa/src/components/TurnProcessView.tsx`
- `apps/stoa/src/components/Composer.tsx`
- `apps/stoa/src/components/EngineDrawer.tsx`
- `apps/stoa/src/components/MarkdownBlocks.tsx`
- `apps/stoa/src/components/SourcesDrawer.tsx`
- `apps/stoa/src/components/WelcomeStage.tsx`
- `apps/stoa/src/components/WorkspacePanel.tsx`
- `apps/stoa/src/components/task/HomeIntro.tsx`
- `apps/stoa/src/components/task/RunningSteps.tsx`
- `apps/stoa/src/components/task/SecondaryChatWindow.tsx`
- `apps/stoa/src/components/task/StatusStrip.tsx`
- `apps/stoa/src/components/task/TaskPage.tsx`
- `apps/stoa/src/components/task/TaskSidebar.tsx`
- `apps/stoa/src/components/task/TaskWorkbench.tsx`
- `apps/stoa/src/components/task/TurnView.tsx`

## Verification

- `bun run verify:all` — All 12 checks passed (`30.4s`)
- `bun run build` — Built `App.tsx` into `.nsh/out` (`2.9 MB js, 9.5 MB bytecode, 38 assets, 376ms`)
