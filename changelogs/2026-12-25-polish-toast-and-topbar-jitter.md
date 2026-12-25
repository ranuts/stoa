# Polish Toast Placement, Localized Auto-Route Labels & Steady TopBar Generating Pill

## Highlights
- **Non-Overlapping, Non-Clipping Desktop Toast (`App.tsx`)**: Moved desktop floating Toast from `bottom-20 right-6` (which overlapped the Composer's Mic/Stop controls) to `top-14 right-5`, switched to `rounded-xl` with `flex-1 min-w-0` text wrapping so long messages never clip at the pill edge.
- **Concise Localized Auto-Route Toast (`src/controllers/turn-controller.ts`)**: Replaced verbose raw English router diagnostics with concise localized labels (`快速对话` / `深度推理` / `视觉识图` / `云端路由`).
- **Zero-Jitter TopBar Streaming Pill (`src/components/TopBar.tsx`)**: Replaced variable-width animated dots (`progressDots()`) in the `TopBar` generating pill with a steady `…` and `shrink-0` so the pill no longer oscillates horizontally every 400ms.

## Affected Files
- `App.tsx`
- `src/controllers/turn-controller.ts`
- `src/components/TopBar.tsx`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 52/52 passed
- Repackaged and relaunched `/Applications/Stoa.app`
