# Bundled Skills Runtime Parity (Desktop + Mobile) & Cross-Platform UI Polish

## Highlights

- **Fixed P0 Bundled Skill Loading Gap (`skills-loader.ts`, `bundled-skills.ts`, `lifecycle-controller.ts`, `verify-quality.ts`)**:
  - Previously, `loadBundledSkills()` only embedded `/explain` and `/review` and only executed inside `if (desktop)`, leaving `/design`, `/motion`, `/unslop`, and `/agent-ui` unloaded at runtime and leaving Mobile with zero bundled skills.
  - Extracted `apps/stoa/src/bundled-skills.ts` mirroring all 6 bundled `apps/stoa/skills/*/SKILL.md` definitions (`agent-ui`, `code-review`, `explain`, `ui-motion`, `unslop-ui`, `visual-artifacts`), wired hydration on **both Desktop and Mobile** (superseding the legacy hardcoded English-only `/review`), and added a mechanical exact-parity check in `scripts/verify-quality.ts` so disk skills and runtime bundled skills can never drift again.
- **Refined All 4 UI/Design Skills for Agent Effectiveness**:
  - Sharpened `/design`, `/unslop`, `/motion`, and `/agent-ui` with crisp `Use when / Skip when` routing, zero duplicated boilerplate, and copy-pasteable minimal code recipes (inline SVG `dotSvg`/`tickSvg`, `window.stoa?.pick()`, CSS `prefers-reduced-motion` guardrails, `openOnError` state machine) usable by both frontier cloud models and local 9B–35B models.
- **Desktop & Mobile Visual/Interaction Audit Fixes**:
  - `TaskPage.tsx`: restored solid floating surface on desktop Jump-to-Latest button (`bg-popover/95 border border-border shadow-md`), aligned queued blank user bubble to Ranui neutral graphite (`bg-secondary border border-border/60`), flattened `starting` indicator to left-rail band with `<LiveDot small />`.
  - `Sidebar.tsx` (Mobile): updated scroll-edge fade gradients from legacy `#1b1b1c` / `#f9fafb` to exact Ranui `--sidebar` tokens (`#111113` dark / `#f7f7f8` light), flattened active row (`bg-muted`), and replaced hardcoded dot hex colors & `transition-all` with semantic tokens and `transition-colors`.
  - `StatusStrip.tsx` & `MarkdownBlocks.tsx`: switched active running tag to `4px` (`rounded`) non-button badge with `<LiveDot small />`, refined code block borders (`rounded-xl border-border`), and eliminated `transition-all`.

## Affected Files

- `apps/stoa/skills/{visual-artifacts,unslop-ui,ui-motion,agent-ui}/SKILL.md`
- `apps/stoa/src/bundled-skills.ts`
- `apps/stoa/src/skills-loader.ts`
- `apps/stoa/src/controllers/lifecycle-controller.ts`
- `apps/stoa/src/wave3-generalization.test.ts`
- `scripts/verify-quality.ts`
- `apps/stoa/src/components/task/TaskPage.tsx`
- `apps/stoa/src/components/Sidebar.tsx`
- `apps/stoa/src/components/task/StatusStrip.tsx`
- `apps/stoa/src/components/MarkdownBlocks.tsx`

## Verification

- `bun run verify:all` (including new bundled-skills runtime parity check)
- `bun run build`
