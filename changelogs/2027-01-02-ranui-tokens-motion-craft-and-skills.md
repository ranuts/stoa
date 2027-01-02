# 2027-01-02 — Ranui Graphite Tokens, Motion Craft Skill, and Multi-Pin Artifact Review

## Highlights

- **Ranui Graphite Palette Alignment (`apps/stoa/nsh.json`, `DESIGN.md`, `apps/stoa/src/artifact-skill.ts`)**:
  - Migrated Light and Dark theme CSS tokens from warm alabaster/obsidian to exact neutral **Ranui v1.0.0 Graphite** (`#ffffff` / `#f7f7f8` / `#f0f0f2` / `#111113` light; `#0a0a0b` / `#111113` / `#18181b` / `#ededef` dark) with verified `>= 4.5:1` WCAG AA contrast across all 6 surfaces (`accent` `#084ec0` light / `#5b9dff` dark, monochrome primary actions).
  - Updated `DESIGN.md` with anti-nesting rules (zero card-inside-card) and critically-damped motion invariants.
- **Bundled `/motion` Skill & Upgraded Artifact Skills (`apps/stoa/skills/`)**:
  - Added `apps/stoa/skills/ui-motion/SKILL.md` (`/motion`) distilling restrained micro-interaction recipes (sliding selection wash, rolling tabular metrics, copy-to-check feedback, 6-digit PIN focus, disclosure physics, reduced-motion guardrails, and anti-disco rules) across both Web Artifacts and native `nsh`.
  - Updated `apps/stoa/skills/artifact/SKILL.md`, `apps/stoa/skills/visual-artifacts/SKILL.md`, and `buildArtifactThemeStyleTag()` to inject Ranui Graphite color variables plus `--ease-standard`, `--ease-snappy`, `--duration-fast`, `--duration-base`, `.tabular`, and `@media (prefers-reduced-motion: reduce)`.
- **Multi-Pin Artifact Review, Native Motion Primitives & UI Fixes**:
  - Upgraded `apps/stoa/src/components/ArtifactPreview.tsx` Pin-Comment overlay to support queuing multiple numbered pins (`1, 2, 3`) with a floating monochrome batch submit bar (`Send Review (N)`), while preserving strict per-render nonce and `navigator.userActivation` verification.
  - Added `nsh`-native motion helpers in `apps/stoa/src/components/ui/Enter.tsx` (`MOTION_STANDARD_STYLE`, `MOTION_SNAPPY_STYLE`, `ReasoningPeekLines`, `CopyFeedbackText`) avoiding `transition: all` and web-only CSS.
  - Fixed `apps/stoa/src/components/TopBar.tsx` mobile Remote pill missing specular rim by using `glassMobilePillClass()`.
  - Fixed `apps/stoa/src/components/task/StatusStrip.tsx` Context Meter dead-click below 50% fill so clicking always triggers `onCompactContext`.

## Affected Files

- `DESIGN.md`
- `apps/stoa/nsh.json`
- `apps/stoa/skills/ui-motion/SKILL.md`
- `apps/stoa/skills/artifact/SKILL.md`
- `apps/stoa/skills/visual-artifacts/SKILL.md`
- `apps/stoa/src/artifact-skill.ts`
- `apps/stoa/src/components/ArtifactPreview.tsx`
- `apps/stoa/src/components/TopBar.tsx`
- `apps/stoa/src/components/task/StatusStrip.tsx`
- `apps/stoa/src/components/ui/Enter.tsx`
- `changelogs/README.md`
- `changelogs/2027-01-02-ranui-tokens-motion-craft-and-skills.md`

## Verification

- `bun run verify:all` (typecheck, `verify-quality.ts`, `theme-contrast.test.ts`, full unit & component suites).
