# `affectUI` Distillation: `openOnError` Tool Calls & Bundled `/agent-ui` Skill

## Highlights

- **Smart `openOnError` Tool Call Expansion (`ToolActivityTimeline.tsx`)**:
  - Distilled from `flohoeller/affectui`'s `ToolCallCard`: failed tool calls (`status === "error"` or error output) now auto-expand their detail payload immediately so users see the exact failure without extra clicks, while respecting explicit manual user toggles and auto-folding back if a retry recovers.
  - Replaced `transition-all` on the tool-group disclosure button with `transition-colors`.
- **Bundled `/agent-ui` Skill (`apps/stoa/skills/agent-ui/SKILL.md`) & `DESIGN.md`**:
  - Permanently distilled `affectUI` (Web + Mobile + 12 AI Agent UX guides) into Stoa's bundled `/agent-ui` skill and `DESIGN.md`: zero-layout-shift streaming, `still` zero-cost historical turns, `openOnError` tool traces, actionable context-window breakdowns, HITL confirm→fold decision queues, and mobile companion patterns (Catch Up, Live View handoff, touch scrubbing, 44pt ergonomics).

## Affected Files

- `DESIGN.md`
- `apps/stoa/skills/agent-ui/SKILL.md`
- `apps/stoa/src/components/ToolActivityTimeline.tsx`

## Verification

- `bun run verify:all` (all 12 checks passing)
- `bun run build` (full production bundle passing)
