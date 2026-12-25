# 2026-12-25 · Enforce Standard Tailwind CSS Design Tokens (Zero JIT Arbitrary Syntax)

## Highlights
- **Zero Tailwind JIT Arbitrary Syntax (`[...]`)**:
  - Replaced all 701 arbitrary-value Tailwind classes (`text-[11px]`, `rounded-[10px]`, `w-[384px]`, `active:scale-[0.96]`, `bg-accent/[0.04]`, `leading-[19px]`, etc.) across 31 `.tsx` files with standard Tailwind CSS design tokens (`text-xs`, `text-sm`, `rounded-xl`, `w-96`, `active:scale-95`, `bg-accent/5`, `leading-5`, etc.).
- **Permanent Mechanical Gate & Repo Rule**:
  - Added Check #8 to `scripts/verify-quality.ts` failing CI/pre-commit immediately if any `.tsx` file introduces Tailwind arbitrary bracket syntax (`[...]`).
  - Documented the zero-JIT Tailwind token invariant in `AGENTS.md`.

## Affected Files
- `scripts/verify-quality.ts`, `AGENTS.md`
- `App.tsx` and 30 `src/components/**/*.tsx` files

## Verification
- `bun scripts/verify-quality.ts` — passed (0 Tailwind arbitrary JIT tokens across all TSX files)
- `nsh check` & `nsh test` — passed
