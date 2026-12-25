# 2026-12-25 — Unify Composer Permission Pill to Neutral Ghost Style

## Highlights

- Removed the clashing `bg-amber-500/10` peach background and blue `accent` zap icon on the Composer `Auto` permission mode button in `src/components/Composer.tsx`.
- Unified all three permission modes (`Ask`, `Read-Only`, `Auto`) to the same calm, monochrome ghost pill (`hover:bg-muted/70`, `tone="muted"` icon, `text-muted-foreground` label) matching Claude Desktop / Cursor / Linear toolbar restraint.

## Verification

- `node scripts/verify-quality.mjs` — PASS
- `nsh check` & `nsh test` — PASS (`53/53`)
- `bash scripts/package-macos.sh` — PASS (`Stoa.app` packaged and launched)
