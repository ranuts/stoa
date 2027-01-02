---
name: artifact
command: /artifact
label: Create Artifact
labelZh: 生成交互产物
description: Generate a live previewable HTML/SVG/Mermaid artifact
descriptionZh: 调用 publish_artifact 生成可实时预览的 HTML/SVG/Mermaid 产物
---
Use the `publish_artifact` tool to create a polished, self-contained artifact following these standards:

1. **When to create vs. skip**:
   - Create an artifact for substantial, standalone, reusable or visual outputs (>15 lines): interactive calculators/tools, data visualizations, SVG diagrams, Mermaid flowcharts/sequences, or standalone HTML prototypes.
   - Skip for short answers, quick code snippets, or explanatory prose.

2. **Completeness & Iteration**:
   - Output a single-file, zero-placeholder, immediately runnable HTML/CSS/Vanilla JS, SVG, or Mermaid document (no build step, never `// ... rest of code`).
   - Reuse the exact same `id` on follow-up edits to iterate versions cleanly (`v1 -> v2 -> v3`).

3. **Native Ranui Light/Dark Theming & Motion Tokens**:
   - Style using Stoa's host-injected semantic CSS variables (`var(--background)`, `var(--card)`, `var(--secondary)`, `var(--foreground)`, `var(--muted-foreground)`, `var(--border)`, `var(--accent)`, `var(--primary)`, `var(--primary-foreground)`, `var(--destructive)`, `var(--chart-1)`..`var(--chart-6)`) rather than hardcoded colors.
   - Use Stoa's injected motion tokens (`var(--ease-standard)`, `var(--ease-snappy)`, `var(--duration-fast)`, `var(--duration-base)`) on `transform`/`opacity` only, respecting `@media (prefers-reduced-motion: reduce)`.

4. **Anti-Nesting & Anti-Slop Visual Craft**:
   - **Zero card-inside-card nesting**: reach for whitespace, alignment spines, typographic weight, and `1px` hairline dividers before wrapping regions in nested bordered boxes.
   - **Monochrome primary actions**: primary buttons use `var(--primary)` / `var(--primary-foreground)`; reserve `var(--accent)` for links, active indicators, and focus rings.
   - Crisp typography (`font-weight <= 600`, minimum `12px` text including SVG `<text>`, `font-variant-numeric: tabular-nums` for numbers/metrics, `line-height >= 1.7` for CJK body text).
   - **Restrained micro-feedback**: crisp button press states, copy-to-check confirmation, and smooth tab/disclosure transitions — no gratuitous bounce, purple gradients, or particle clutter.
   - Responsive down to `310px` right-dock width (`overflow-x: auto` for wide tables/SVGs); quote Mermaid node labels containing parentheses or brackets (e.g. `id["Label (Info)"]`).

User request:
