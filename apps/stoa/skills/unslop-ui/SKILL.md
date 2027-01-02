---
name: unslop-ui
command: /unslop
label: Unslop Dashboard & UI
labelZh: 界面去噪与质感重构
description: Audit and redesign generic AI-generated dashboards, admin screens, or settings pages via content inventory and 5-layer fixes
descriptionZh: 按内容守恒清单与 5 层重构法，将“AI 味/卡片套卡片”的仪表盘、后台或设置页打磨成克制高级的产品界面
---
Redesign a generic ("vibecoded") dashboard, admin screen, or settings page into a calm Ranui-grade product UI while **never dropping or fabricating a single data point**. On brief prompts, act decisively on the first pass instead of interrogating with clarifying questions — deliver the redesigned UI plus 2–3 concise `Before → After` reasons. Skip for pure motion tweaks (`/motion`) or multi-option visual proposals (`/design`).

### Step 1: Content Inventory Contract (Before Editing)

List every label, number, date, status, nav item, action, and chart in the source.
- Keep exact values, routes, handlers, and test IDs.
- Never invent fake KPIs, trends, or sparklines to fill space — remove empty slots and report any removed duplicates at the end.

### Step 2: Diagnose the 9 AI-Slop Signs

Flag which apply: (1) random gaps off scale, (2) nested card-inside-card boxes, (3) weak KPI numbers (<2.5× label size), (4) loud badges everywhere or flat grey everywhere, (5) repeated dates/redundant text, (6) meaningless uniform icons, (7) full chart libraries squeezed into small KPI cards, (8) clipping/mid-number wrapping, (9) competing primary buttons.

### Step 3: Fix in Strict Order (`Space → Color → Radius → Type → Micro-Charts`)

1. **Space**: only `4, 6, 8, 12, 16, 20, 24, 32px`; `6–8px` inside a tight pair, `12–16px` between groups, `24px` page inset; one idea per stat block; align left edges on one vertical spine.
2. **Color**: flat `var(--background)` canvas + `1px` `var(--border)` hairlines, almost zero shadows; **one primary CTA per view** (`var(--primary)`); status uses WCAG AA soft fill + text (`--ok-bg`/`--ok-fg`, `--wait-bg`/`--wait-fg`, `--bad-bg`/`--bad-fg`) + explicit status word.
3. **Radius & Controls**: `16px` stat cards · `12px` panels · `10px` item cards · `8px` inputs · `6px` buttons/nav · **`4px` status tags (`.stoa-pill`, never full pills so labels never look like buttons)**. Sidebar counts are quiet muted `tabular-nums` text; empty states = 1 icon + 1 sentence + 1 action.
4. **Type**: KPI figures `36–38px / 600`, `-0.03em` tracking, `tabular-nums` (`.stoa-stat-num`); deliberate small page title (`18–20px / 600`) so real numbers lead; sentence-case section labels (never all-caps).
5. **Real-Data Micro-Charts** (highlight only the active window; keep other bars/dots `var(--border)`):

```js
// Dot Matrix SVG (activity over time)
const dotSvg = (vals, from, to, c = "var(--chart-2)") => {
  const g = 7, rows = 5, h = rows * g, max = Math.max(...vals, 1);
  return `<svg viewBox="0 0 ${vals.length * g} ${h}" width="100%" height="${h}">${vals.flatMap((v, i) =>
    Array.from({ length: v > 0 ? Math.max(1, Math.round((v / max) * rows)) : 0 }, (_, k) =>
      `<circle cx="${i * g + 3.5}" cy="${h - k * g - 3.5}" r="2" fill="${i >= from && i <= to ? c : "var(--border)"}"/>`)).join("")}</svg>`;
};
// Tick Sparkline SVG (single series with peak)
const tickSvg = (vals, from, to, c = "var(--accent)", h = 36) => {
  const g = 7, max = Math.max(...vals, 1);
  return `<svg viewBox="0 0 ${vals.length * g} ${h}" width="100%" height="${h}" preserveAspectRatio="none">${vals.map((v, i) =>
    `<line x1="${i * g + 3.5}" x2="${i * g + 3.5}" y1="${h}" y2="${h - Math.max(2, (v / max) * h)}" stroke="${i >= from && i <= to ? c : "var(--border)"}" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join("")}</svg>`;
};
// Precision progress bar: <div class="stoa-bar stoa-bar-lg"><i style="--v:72;--c:var(--chart-3)"></i></div>
```

### Step 4: Verify & Summarize

Check before delivering: inventory parity 100%, zero card-inside-card, 1 primary CTA, squint test puts numbers first, AA >= 4.5:1 in Light & Dark, focus rings visible, responsive to `360px` (mobile touch targets `>= 44pt`). Finish with 3–5 `Before → After` lines plus any removed duplicates.

Request:
