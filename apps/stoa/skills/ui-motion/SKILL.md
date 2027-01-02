---
name: ui-motion
command: /motion
label: UI Motion & Micro-Interactions
labelZh: 界面动效与微交互打磨
description: Upgrade stiff UI controls into calm, tactile micro-interactions without changing palette/layout or adding bounce clutter
descriptionZh: 打磨按钮触感、复制变勾、滑动选中态、数字滚动与展开过渡，克制优雅不改色板不堆砌特效
---
Upgrade stiff interactions into calm, tactile, high-craft motion while **preserving existing palette and layout**. Skip when the layout itself needs restructuring (use `/unslop`).

### 1. Pick Surface Mode First

- **Tool / Workbench / Chat / Settings (Default)**: Critically-damped precision (`cubic-bezier(0.2, 0, 0, 1)`, `140–200ms`), **zero overshoot/bounce**.
- **Marketing / Hero Showcase**: At most **one** expressive signature reveal; keep every interactive control crisp.

### 2. Core Micro-Interaction Recipes

1. **Press & Copy-to-Check**: immediate press feedback (`scale(0.96)`, `140ms`); copy swaps to `✓ Copied` for `1600ms` then restores.
2. **Single Sliding Wash**: tabs/segmented controls move one continuous highlight wash (`transform`) instead of per-item flashing or nested pills.
3. **Tabular Numeric Continuity**: always set `font-variant-numeric: tabular-nums` on live counters (`%`, `tok/s`, timers) so digits never jitter horizontally.
4. **Disclosure & Thinking Rhythm**: rotate chevrons `140ms`, animate `opacity`/`transform` only — never animate `height` with `transition: all`.
5. **Confirm → Pause → Fold**: resolved approval/decision rows show a brief confirmation (~1s) before folding away so clicks never feel lost.
6. **6-Digit PIN Cells**: discrete monospace slots with crisp active-slot accent border and instant per-digit fill state.

### 3. Target-Specific Guardrails

- **Web / HTML Artifacts**: animate `transform` and `opacity` only; NEVER use `transition: all` or transition theme colors (keep Light/Dark switching instant):

```css
.btn { transition: transform var(--duration-fast, 140ms) var(--ease-snappy, cubic-bezier(0.33,0,0.15,1)), opacity 140ms ease; }
.btn:active { transform: scale(0.96); }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }
```

- **Native `nsh` Apps**: use `createMotion`, `spring(360, 32)`, `LiveDot`, `Enter` (`still` on settled history items), and discrete opacity classes — never web-only `background-clip: text`, `mask-image`, or Tailwind `[...]` arbitrary brackets.

Target component or interaction:
