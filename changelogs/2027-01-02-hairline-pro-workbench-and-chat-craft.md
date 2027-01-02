# Hairline Pro Desktop Workbench, Flat HITL Interrupts & Native Reasoning Peek

## Highlights

- **Editorial Monochrome Split (`1B`) + Native OS Chrome (`2A`)**: Removed desktop floating-card gutters (`pr-2`/`pb-2`) and glass pill overlays across `TaskWorkbench`, `TaskSidebar`, `WorkspacePanel`, `SourcesDrawer`, `SecondaryChatWindow`, and `StatusStrip`, replacing them with a seamless 0px-gap Hairline Pro grid (`border-r` / `border-l` / `border-t border-border`, `bg-sidebar` chrome, flat `bg-background` canvas).
- **Flush 6-Tab Inspector Header**: Replaced pill-in-pill dock tabs in `WorkspacePanel` with flush bottom-bordered underline tabs (`h-11 px-2 border-b-2 border-foreground`), fitting all 6 tabs cleanly at 384px without nested chrome.
- **Flat Left-Rail HITL & Process Craft**:
  - Flattened `ApprovalCard`, `QuestionCard`, `WorkCopyBar`, cross-thread `waitingElsewhere`, and high-context banners into Ranui left-rail interrupt bands (`rounded-r-xl bg-secondary border-l-2`).
  - Added numbered `1 / 2 / 3` hairline option rows in `QuestionCard`.
  - Flattened `RunningSteps` into a borderless left-rail disclosure with `LiveDot small`.
  - Integrated native `ReasoningPeekLines` (latest 3 streaming reasoning lines with discrete progressive opacity) and `LiveDot small` into `TurnProcessView`.
- **Crisp Single-Border Desktop Composer**: Removed floating card drop-shadow on desktop `Composer` and aligned focus ring contrast to `border-foreground/35`.

## Affected Files

- `apps/stoa/src/components/ui/glass.ts`
- `apps/stoa/src/components/task/TaskWorkbench.tsx`
- `apps/stoa/src/components/task/TaskSidebar.tsx`
- `apps/stoa/src/components/task/ApprovalCard.tsx`
- `apps/stoa/src/components/task/QuestionCard.tsx`
- `apps/stoa/src/components/task/RunningSteps.tsx`
- `apps/stoa/src/components/task/StatusStrip.tsx`
- `apps/stoa/src/components/task/WorkCopyBar.tsx`
- `apps/stoa/src/components/task/SecondaryChatWindow.tsx`
- `apps/stoa/src/components/TurnProcessView.tsx`
- `apps/stoa/src/components/WorkspacePanel.tsx`
- `apps/stoa/src/components/SourcesDrawer.tsx`
- `apps/stoa/src/components/Composer.tsx`

## Verification

- `bun run verify:all` (typecheck, quality gate, and full test suites)
