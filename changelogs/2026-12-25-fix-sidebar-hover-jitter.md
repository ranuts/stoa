# Fix Sidebar Thread Row Hover Jitter

## Highlights
- Eliminated layout-shift hover jitter on Sidebar thread rows (`src/components/Sidebar.tsx`): instead of conditionally mounting/unmounting the `w-6 h-6` (`···`) actions button inside `<If when={... hoveredId() === s().id}>` (which shrunk the `flex-1` title width by 30px on hover and caused text reflow / mouseenter-mouseleave oscillation), the `w-6 h-6 shrink-0` slot is now always reserved when not in multi-select mode and toggled purely via `opacity` + `pointerEvents`.

## Affected Files
- `src/components/Sidebar.tsx`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 52/52 passed
- Repackaged and relaunched `/Applications/Stoa.app`
