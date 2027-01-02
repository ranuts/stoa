---
name: ui-motion
command: /motion
label: UI Motion & Micro-Interactions
labelZh: 界面动效与微交互打磨
description: Audit and elevate UI motion, tactile button feedback, sliding selection washes, rolling numbers, and smooth transitions without over-animating
descriptionZh: 诊断并打磨界面动效、按钮触感反馈、滑动选中底色、数字滚动与过渡曲线，克制优雅不堆砌特效
---
Audit the target UI and upgrade stiff or lifeless interactions into calm, tactile, high-craft motion — inspired by **Ran Design (`ranui`)**, **Motion / Motion Primitives**, **Animate UI**, **NumberFlow**, **dnd-kit**, and **Apple HIG**, while strictly preventing visual noise or "disco" over-animation.

### 1. First Decide the Surface Mode (Non-Negotiable)

- **Tool / Workbench / Settings / Chat UI (Default)**: Spend motion budget on **precision and clarity**, never spectacle. Use critically-damped curves (`cubic-bezier(0.2, 0, 0, 1)`, 140–220ms), **zero overshoot/bounce**, and preserve existing layout & palette.
- **Marketing / Landing / Showcase Hero**: May spend **one** signature expressive moment (e.g., scroll-linked reveal, interactive Liquid Glass highlight, or subtle ambient backdrop), while keeping all interactive controls calm and crisp.

### 2. High-Value Micro-Interaction Recipes to Apply Where Missing

1. **Tactile Press & Copy-to-Check Feedback (`Animate UI` / `Motion Primitives`)**:
   - Interactive buttons get immediate 0–100ms feedback (`active:scale-95` or subtle luminance shift).
   - Copy / command actions morph smoothly from copy icon to `✓ Copied` and settle back after ~1.6s instead of showing no confirmation.
2. **Single Sliding Selection Wash (`Motion` layout / `ranui` chrome)**:
   - Segmented tabs, sidebar active rows, and dropdown menus use **one continuous sliding wash** that travels between items cleanly — never concentric bordered pills inside bordered cards, and never per-row flashing.
3. **Rolling Tabular Metrics (`NumberFlow` style)**:
   - Live counters (percentages, `tok/s`, timers, progress, balances) always use `font-variant-numeric: tabular-nums` and smooth vertical transition / subtle settle pulse so changing digits never jitter horizontally.
4. **Disclosure & Thinking Chain Rhythm**:
   - Expandable sections (thinking chains, tool timelines, accordions) animate opacity/transform with a crisp rotating chevron (`140ms`); never animate layout-thrashing `height` with `transition: all`.
5. **Drag & Reorder Physics (`dnd-kit` pattern)**:
   - Reorderable lists and pin annotations communicate lift (slight scale/shadow) and neighbor displacement smoothly, snapping back cleanly on drop.
6. **6-Digit PIN & Focused Form Feedback**:
   - Verification / pairing PIN inputs render discrete monospace cells with crisp focus ring and subtle per-digit entry confirmation.

### 3. Hard Performance, Platform & Anti-Slop Guardrails

- **No `transition: all`**: Animate only `transform` and `opacity` (and explicit box geometry where required). Never transition theme color tokens (`background`, `color`, `border-color`) so light/dark theme switches stay instant and crisp.
- **Native `nsh` vs Web Artifacts**:
  - In **Web / HTML Artifacts**: use Stoa's injected `--ease-standard`, `--ease-snappy`, `--duration-fast`, `--duration-base` CSS variables + Web Animations API + `@media (prefers-reduced-motion: reduce)`.
  - In **Native `nsh` apps**: use `createMotion`, `spring(360, 32)`, `LiveDot`, and discrete opacity stepping — never rely on web-only CSS (`background-clip: text`, `mask-image`).
- **Keep existing layout & palette**: Upgrade tactile feedback, transitions, numeric continuity, and drag feel without redesigning colors or adding gratuitous glow/particle/3D tilt effects.
- **Reduced motion first**: Under `prefers-reduced-motion: reduce`, disable travel/spring movement and fall back to instant or short opacity fades.

Target page or component to polish:
