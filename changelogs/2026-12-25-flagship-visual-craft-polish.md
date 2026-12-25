# Flagship Visual Craft Polish (Claude Desktop / Linear Surface Elevation)

## Highlights
- **Elevated Composer Card & Monochrome Stop Control (`src/components/Composer.tsx`)**: Upgraded Composer from a flat gray unfocused fill (`bg-secondary/85`) to an always-elevated `bg-card` surface with hairline `border-border/90` + `shadow-sm` (deepening smoothly on focus), and replaced the harsh red destructive Stop button with a calm monochrome `bg-foreground` circular Stop button matching Claude Desktop & ChatGPT.
- **Elevated Active Thread Card (`src/components/Sidebar.tsx`)**: Upgraded active sidebar thread row to a subtle floating `bg-card border border-border/65 shadow-xs` card on the tinted sidebar canvas, with refined `11px` tracking-wide date group headings (`今天` / `昨天`).
- **Quiet TopBar & Refined Conversation Rhythm (`src/components/TopBar.tsx`, `src/components/MessageList.tsx`, `src/components/WelcomeStage.tsx`)**:
  - Removed redundant `Generating…` TopBar pill so generation status stays focused in the message stream and sidebar dot.
  - Refined user message bubbles with directional `rounded-2xl rounded-tr-sm` geometry + subtle `border-border/50`, upgraded the prefill thinking indicator into a calm tonal pill (`bg-secondary/75 border border-border/50`) with an accent sparkles icon, and elevated WelcomeStage starter chips to hairline `bg-card` pills.

## Affected Files
- `src/components/Composer.tsx`
- `src/components/Sidebar.tsx`
- `src/components/TopBar.tsx`
- `src/components/MessageList.tsx`
- `src/components/WelcomeStage.tsx`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 52/52 passed
- Repackaged and relaunched `/Applications/Stoa.app`
