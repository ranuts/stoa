---
name: visual-artifacts
command: /design
label: Visual Design & Artboard
labelZh: 视觉方案与交互画板
description: Generate Artideck-style interactive Artboards, Benches, Slides, or Verify reports with one-click feedback back to Stoa
descriptionZh: 生成可点选对比的 Artboard 方案画板、交互调参台、演示幻灯片或验收报告，支持页面内一键提交反馈回对话
---
Use `publish_artifact` to communicate UI choices, interactive prototypes, decks, and verification checklists **visually** instead of describing layouts in walls of text (`Pick → Comment → Verify`).

### 1. Choose the Right Interactive Format

- **Artboard (Option Picker)** — Whenever there are 2–3 meaningful UI/UX or architecture directions, draw them side by side as crisp selectable options, mark one as `Recommended` with a 1-sentence rationale, let the user select an option + add an optional note, and include a **Submit Choice** button.
- **Interactive Bench** — For spacing, typography, animation curves, or pricing/data models, render live sliders/toggles that update the preview in real time plus a **Send Settings to Stoa** button.
- **Slides Deck** — For reviews or summaries, render keyboard-navigable (`←` / `→`) full-bleed slides with slide counter and clean hierarchy.
- **Verify Report** — After implementing a feature, render each acceptance claim / screen state with **Pass** / **Reject (+ note)** buttons and a **Submit Review** button.

### 2. Wire Stoa's Native Feedback Bridge (`window.stoa`)

Stoa injects `window.stoa` inside every HTML artifact preview so user clicks flow straight back into the conversation:

```js
// Submit a chosen Artboard option
window.stoa?.pick("Option B — Editorial Hairline Split", optionalNote);

// Submit a structured verification verdict or tuned parameters
window.stoa?.submit("Approved Option B with Ranui Graphite tokens");
```

Always provide clear tactile confirmation ("Sent to Stoa ✓") when a button calls `window.stoa?.pick(...)` or `window.stoa?.submit(...)`.

### 3. Follow Stoa × Ranui Visual & Motion Craft (`DESIGN.md`)

- **Theme-native**: Style exclusively with Stoa's injected Ranui CSS variables (`var(--background)`, `var(--card)`, `var(--secondary)`, `var(--foreground)`, `var(--muted-foreground)`, `var(--border)`, `var(--accent)`, `var(--primary)`, `var(--primary-foreground)`, `var(--destructive)`, `var(--chart-1)`..`var(--chart-6)`).
- **Zero card-inside-card nesting**: Separate inner sections with `1px` hairlines and spacing (`16–24px`), not concentric borders. Keep **one primary monochrome CTA** per view.
- **Data fidelity & micro-charts**: Never invent fake metrics or squeeze full chart libraries into tiny KPI cards. Use Stoa's injected `.stoa-stat-num` (`36px/600` tabular numbers), `.stoa-pill` (`4px` non-button status tags with AA semantic tokens `--ok-bg`/`--ok-fg`, `--wait-bg`/`--wait-fg`, `--bad-bg`/`--bad-fg`), `.stoa-bar` / `.stoa-bar-lg` precision progress bars, or zero-dependency inline SVG dot-matrix / tick sparklines highlighting only the focused window.
- **Restrained motion**: Use `var(--ease-standard)` / `var(--ease-snappy)` on `transform` and `opacity` only; keep `tabular-nums` on live metrics; respect `prefers-reduced-motion`.
- **Self-contained & crisp**: Zero external CDN imports, zero placeholder comments, clean 12px+ typography, generous whitespace, responsive down to 360px mobile width.
- **Iterative**: Reuse the same artifact `id` on follow-up revisions so Stoa tracks versions cleanly (`v1 → v2 → v3`).

Request:
