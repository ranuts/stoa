/**
 * Industry-best-practice Artifact authoring guidelines synthesized from
 * Anthropic Claude Artifacts, `web-artifacts-builder`, and Generative UI
 * semantic theming standards — optimized for both frontier cloud models and
 * 9B–35B local models.
 */

export const ARTIFACT_TOOL_DESCRIPTION = [
  "Publish a self-contained visual or interactive artifact into Stoa's live right-hand Artifact Preview panel.",
  "WHEN TO USE: substantial, standalone, visual or interactive outputs (>15 lines) — interactive calculators/tools, data visualizations, SVG diagrams, Mermaid flowcharts/sequences, or standalone HTML prototypes.",
  "WHEN NOT TO USE: short explanations, quick code snippets, or conversational answers.",
  "ITERATION: reuse the exact same `id` to publish v2/v3; always provide complete working code (never `// ... rest of code` placeholders).",
  "DESIGN & THEME: Stoa injects semantic CSS vars (`--background`, `--card`, `--secondary`, `--foreground`, `--muted-foreground`, `--border`, `--accent`, `--primary`, `--primary-foreground`, `--destructive`, `--chart-1`..`--chart-6`) into HTML/SVG previews. Use them instead of hardcoded light/dark colors; avoid cliché purple gradients or generic centered-everything AI slop; keep text >= 12px, use `font-variant-numeric: tabular-nums` for metrics, make layouts responsive down to 310px width, embed images as `data:` URLs or SVG (requests to other sites are blocked, only scripts, styles and fonts from jsDelivr, cdnjs, unpkg, Tailwind and Google Fonts load), and quote Mermaid labels containing parentheses/brackets.",
].join(" ");

export const ARTIFACT_SKILL_PROMPT = `Use the \`publish_artifact\` tool to create a polished, self-contained artifact following these standards:
1. Completeness: Single-file, zero-placeholder, immediately runnable HTML/CSS/Vanilla JS, SVG, or Mermaid (no build step, no fabricated external image URLs).
2. Native Light/Dark Theming: Style with Stoa's injected CSS variables (\`var(--background)\`, \`var(--card)\`, \`var(--secondary)\`, \`var(--foreground)\`, \`var(--muted-foreground)\`, \`var(--border)\`, \`var(--accent)\`, \`var(--primary)\`, \`var(--chart-1)\`..\`var(--chart-6)\`) rather than hardcoded white/slate colors.
3. Anti-Slop Craft: Intentional visual hierarchy, crisp spacing, restrained typography (weight <= 500, >= 12px, \`tabular-nums\` for numbers), responsive down to 310px dock width, no cliché purple gradients.
4. Iteration: Reuse the same \`id\` on follow-up edits to produce v2/v3 cleanly.

User request: `;

export function buildArtifactThemeStyleTag(dark: boolean): string {
  const vars = dark
    ? {
        background: "#0e0e11",
        card: "#16161b",
        secondary: "#131317",
        foreground: "#f0f0f2",
        mutedForeground: "#8e8e98",
        border: "#26262f",
        accent: "#48aeff",
        primary: "#f0f0f2",
        primaryForeground: "#111114",
        destructive: "#ff676d",
        chart1: "#48aeff",
        chart2: "#4ade80",
        chart3: "#fbbf24",
        chart4: "#f472b6",
        chart5: "#a78bfa",
        chart6: "#2dd4bf",
      }
    : {
        background: "#fbfbfa",
        card: "#ffffff",
        secondary: "#f4f3f0",
        foreground: "#141416",
        mutedForeground: "#6c6c75",
        border: "#e6e5e0",
        accent: "#0a6cff",
        primary: "#141416",
        primaryForeground: "#ffffff",
        destructive: "#d70f2f",
        chart1: "#0a6cff",
        chart2: "#15803d",
        chart3: "#b45309",
        chart4: "#be185d",
        chart5: "#6d28d9",
        chart6: "#0f766e",
      };

  return `<style id="stoa-artifact-theme">:root{--background:${vars.background};--card:${vars.card};--secondary:${vars.secondary};--foreground:${vars.foreground};--muted-foreground:${vars.mutedForeground};--border:${vars.border};--accent:${vars.accent};--primary:${vars.primary};--primary-foreground:${vars.primaryForeground};--destructive:${vars.destructive};--chart-1:${vars.chart1};--chart-2:${vars.chart2};--chart-3:${vars.chart3};--chart-4:${vars.chart4};--chart-5:${vars.chart5};--chart-6:${vars.chart6};color-scheme:${dark ? "dark" : "light"};}*{box-sizing:border-box;}body{margin:0;background:var(--background);color:var(--foreground);font:14px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;-webkit-font-smoothing:antialiased;}</style>`;
}
