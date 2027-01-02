/**
 * Industry-best-practice Artifact authoring guidelines synthesized from
 * Ran Design (`ranui` v1.0.0), Anthropic Claude Artifacts, restrained
 * micro-interaction craft (`Motion` / `NumberFlow` / `Animate UI`), and
 * Generative UI semantic theming standards — optimized for both frontier
 * cloud models and 9B–35B local models.
 */

export const ARTIFACT_TOOL_DESCRIPTION = [
  "Publish a self-contained visual or interactive artifact into Stoa's live right-hand Artifact Preview panel.",
  "WHEN TO USE: substantial, standalone, visual or interactive outputs (>15 lines) — interactive calculators/tools, data visualizations, SVG diagrams, Mermaid flowcharts/sequences, or standalone HTML prototypes.",
  "WHEN NOT TO USE: short explanations, quick code snippets, or conversational answers.",
  "ITERATION: reuse the exact same `id` to publish v2/v3; always provide complete working code (never `// ... rest of code` placeholders).",
  "DESIGN, THEME & MOTION: Stoa injects Ranui Graphite CSS vars (`--background`, `--card`, `--secondary`, `--foreground`, `--muted-foreground`, `--border`, `--accent`, `--primary`, `--primary-foreground`, `--destructive`, `--ok-bg`/`--ok-fg`, `--wait-bg`/`--wait-fg`, `--bad-bg`/`--bad-fg`, `--chart-1`..`--chart-6`), motion tokens (`--ease-standard`, `--ease-snappy`, `--duration-fast`, `--duration-base`), and micro-UI helpers (`.tabular`, `.stoa-stat-num`, `.stoa-pill` 4px non-button status pills, `.stoa-bar` / `.stoa-bar-lg` precision progress bars) into HTML/SVG previews. Use them instead of hardcoded colors; avoid nested card-inside-card boxes (prefer whitespace and 1px hairlines); keep one primary monochrome CTA per view (`--primary`); never invent fake metrics or squeeze full chart libraries into tiny KPI cards (prefer minimal inline SVG dot/tick/bar micro-charts from real data); avoid cliché purple gradients or excessive bouncy effects; keep text >= 12px, use `font-variant-numeric: tabular-nums` for metrics, make layouts responsive down to 310px width, embed images as `data:` URLs or SVG (requests to other sites are blocked, only scripts, styles and fonts from jsDelivr, cdnjs, unpkg, Tailwind and Google Fonts load), and quote Mermaid labels containing parentheses/brackets.",
].join(" ");

export const ARTIFACT_SKILL_PROMPT = `Use the \`publish_artifact\` tool to create a polished, self-contained artifact following these standards:
1. Completeness: Single-file, zero-placeholder, immediately runnable HTML/CSS/Vanilla JS, SVG, or Mermaid (no build step, no fabricated external image URLs).
2. Native Ranui Light/Dark Theming & Motion: Style with Stoa's injected CSS variables (\`var(--background)\`, \`var(--card)\`, \`var(--secondary)\`, \`var(--foreground)\`, \`var(--muted-foreground)\`, \`var(--border)\`, \`var(--accent)\`, \`var(--primary)\`, \`var(--chart-1)\`..\`var(--chart-6)\`) and motion tokens (\`var(--ease-standard)\`, \`var(--ease-snappy)\`, \`var(--duration-fast)\`, \`var(--duration-base)\`) on \`transform\`/\`opacity\` only.
3. Anti-Nesting & Anti-Slop Craft: Flat hairline hierarchy (zero card-inside-card), one monochrome primary CTA per view, 4px rectangular status tags (\`.stoa-pill\`), crisp tabular KPI numbers (\`.stoa-stat-num\`), real-data-only micro-charts (dot matrix / tick sparkline / \`.stoa-bar\`), responsive down to 310px dock width, no cliché purple gradients or gratuitous bounce.
4. Iteration: Reuse the same \`id\` on follow-up edits to produce v2/v3 cleanly.

User request: `;

export function buildArtifactThemeStyleTag(dark: boolean): string {
  const vars = dark
    ? {
        background: "#0a0a0b",
        card: "#18181b",
        secondary: "#111113",
        foreground: "#ededef",
        mutedForeground: "#a1a1aa",
        border: "#26262b",
        accent: "#5b9dff",
        primary: "#ededef",
        primaryForeground: "#0a0a0b",
        destructive: "#ff676d",
        okBg: "rgba(0,202,80,0.14)",
        okFg: "#4ade80",
        waitBg: "rgba(255,174,0,0.16)",
        waitFg: "#fbbf24",
        badBg: "rgba(255,103,109,0.16)",
        badFg: "#ff8a8f",
        chart1: "#ededef",
        chart2: "#5b9dff",
        chart3: "#00ca50",
        chart4: "#ffae00",
        chart5: "#a1a1aa",
        chart6: "#ff676d",
      }
    : {
        background: "#ffffff",
        card: "#ffffff",
        secondary: "#f7f7f8",
        foreground: "#111113",
        mutedForeground: "#55555e",
        border: "#e4e4e8",
        accent: "#084ec0",
        primary: "#111113",
        primaryForeground: "#ffffff",
        destructive: "#c80d2b",
        okBg: "#e4f9eb",
        okFg: "#187a33",
        waitBg: "#fef3c7",
        waitFg: "#a15600",
        badBg: "#ffe9ea",
        badFg: "#c4262e",
        chart1: "#111113",
        chart2: "#0a6cff",
        chart3: "#107d32",
        chart4: "#aa4d00",
        chart5: "#8a8a94",
        chart6: "#d8001b",
      };

  return `<style id="stoa-artifact-theme">:root{--background:${vars.background};--card:${vars.card};--secondary:${vars.secondary};--foreground:${vars.foreground};--muted-foreground:${vars.mutedForeground};--border:${vars.border};--accent:${vars.accent};--primary:${vars.primary};--primary-foreground:${vars.primaryForeground};--destructive:${vars.destructive};--ok-bg:${vars.okBg};--ok-fg:${vars.okFg};--wait-bg:${vars.waitBg};--wait-fg:${vars.waitFg};--bad-bg:${vars.badBg};--bad-fg:${vars.badFg};--chart-1:${vars.chart1};--chart-2:${vars.chart2};--chart-3:${vars.chart3};--chart-4:${vars.chart4};--chart-5:${vars.chart5};--chart-6:${vars.chart6};--radius-pill:4px;--radius-sm:8px;--radius-md:12px;--duration-fast:140ms;--duration-base:200ms;--ease-standard:cubic-bezier(0.2,0,0,1);--ease-snappy:cubic-bezier(0.33,0,0.15,1);color-scheme:${dark ? "dark" : "light"};}*{box-sizing:border-box;}body{margin:0;background:var(--background);color:var(--foreground);font:14px/1.57 "Geist","Geist Sans",-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;-webkit-font-smoothing:antialiased;}.tabular{font-variant-numeric:tabular-nums;}.stoa-stat-num{font-size:36px;line-height:1.1;font-weight:600;letter-spacing:-0.03em;font-variant-numeric:tabular-nums;}.stoa-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:var(--radius-pill);font-size:11px;font-weight:500;line-height:1.35;white-space:nowrap;}.stoa-pill.ok{background:var(--ok-bg);color:var(--ok-fg);}.stoa-pill.wait{background:var(--wait-bg);color:var(--wait-fg);}.stoa-pill.bad{background:var(--bad-bg);color:var(--bad-fg);}.stoa-bar{position:relative;height:5px;width:100%;border-radius:2px;background:var(--border);overflow:hidden;}.stoa-bar.stoa-bar-lg{height:14px;border-radius:4px;}.stoa-bar>i{position:absolute;inset:0 auto 0 0;width:calc(var(--v,0)*1%);background:var(--c,var(--chart-2));}.stoa-bar>i::after{content:"";position:absolute;left:1px;top:1px;bottom:1px;width:3px;border-radius:1px;background:var(--background);}.stoa-bar.stoa-bar-lg>i::after{left:2px;top:2px;bottom:2px;width:8px;border-radius:2px;}@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:0.01ms!important;animation-iteration-count:1!important;transition-duration:0.01ms!important;scroll-behavior:auto!important;}}</style>`;
}
