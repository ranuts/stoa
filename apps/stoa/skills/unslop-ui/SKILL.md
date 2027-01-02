---
name: unslop-ui
command: /unslop
label: Unslop Dashboard & UI
labelZh: 界面去噪与质感重构
description: Turn a generic AI-generated dashboard, admin screen, or settings page into a calm, Ranui-grade product UI using a strict 5-layer audit and content-preservation contract
descriptionZh: 按严格 5 层重构法与内容守恒清单，将“AI 味/卡片套卡片”的后台、仪表盘或设置页打磨成克制、高级的产品界面
---
Redesign or audit a generic ("vibecoded") dashboard, admin panel, settings page, or data screen into a calm, intentional product UI — fixing one layer at a time in strict order while **never losing or fabricating a single data point**.

### Step 1: Content Inventory Contract (Before Touching Anything)

Before changing layout or styles, enumerate every label, number, date, status, nav item, action, and chart in the source. This list is an immutable contract:

- **Preserve exact values**: keep all numbers, names, dates, and statuses identical. People notice a flipped status or altered metric faster than good spacing.
- **Never invent data**: do not fabricate KPI trends, sparklines, or cards just to fill whitespace. If a slot has no real data, remove the slot.
- **Report cuts explicitly**: if you remove duplicated dates or unsearchable internal codes, list what was removed at the end.
- **Preserve behavior**: keep routes, handlers, form fields, keyboard focus, and test IDs intact.

### Step 2: Diagnose the 9 "AI Slop" Anti-Patterns

Call out which of these apply before rewriting:

1. **Random gaps** — arbitrary pixel margins instead of one shared scale (`4, 6, 8, 12, 16, 20, 24, 32`).
2. **Everything in a box** — nested card-inside-card borders where buttons, stats, and inputs all carry equal heavy chrome.
3. **Weak numbers** — KPI figures barely larger than their labels (key figures need a ~2.5–2.7× jump, e.g. `36–38px/600` vs `13–14px` label).
4. **Same-weight color** — every badge screaming, or the entire screen washed out in uniform grey.
5. **Repeated or useless text** — same date twice, redundant labels repeating what the value already says.
6. **Generic uniform icons** — decorative icons with no semantic link to their label (if an icon adds no meaning, remove it).
7. **Decorative charts** — oversized default chart libraries squeezed into tiny stat cards.
8. **Clipping or accidental wrapping** — text colliding with card edges or wrapping metrics mid-number.
9. **Too many primary actions** — multiple competing primary buttons on one view (keep **one primary CTA per view**; demote secondary actions to outline or ghost).

### Step 3: Fix One Layer at a Time (Strict Order)

Never skip ahead — color cannot rescue broken spacing, and typography fails inside a noisy box hierarchy.

1. **Space**
   - Stick strictly to `4 / 6 / 8 / 12 / 16 / 20 / 24 / 32px`.
   - Proximity groups: `6–8px` inside a tight pair, `12–16px` between sibling groups, `24px` page breathing room.
   - **One idea per card/stat block**. Align left edges of title, tabs, cards, and lists on one vertical spine.
2. **Color & Surface Hierarchy (Stoa × Ranui Dual-Theme)**
   - Flat `#ffffff` / `#0a0a0b` primary canvas + `1px` `var(--border)` hairlines; almost zero drop shadows.
   - **One primary CTA per view** (`var(--primary)` monochrome button — or the product's single brand accent if explicitly given). Secondary actions become plain text or subtle outline.
   - Semantic status colors use **soft fill + WCAG AA (>= 4.5:1) text** AND always include the status word (color is never the sole indicator).
3. **Radius & Component Grammar**
   - Larger surface = larger radius: `16px` stat cards · `12px` columns/panels · `10px` item cards · `8px` inputs/controls · `6px` nav/buttons · **`4px` status pills (`border-radius: 4px`, NEVER `9999px` pill shape, so status tags read as labels rather than clickable buttons)**.
   - Counts in sidebars/headers are quiet `tabular-nums` muted text at the right edge, not loud badges.
   - Empty states: **1 icon + 1 sentence + 1 action** (zero decorative illustrations).
4. **Typography**
   - Key stat number: `36–38px / 600`, tight tracking (`-0.03em`), `font-variant-numeric: tabular-nums` (`.stoa-stat-num`).
   - Small deliberate page title (`18–20px / 600`) so real metrics lead the visual hierarchy.
   - Weight `500` for clickable controls, `400` for descriptions, `600` strictly for headings and primary numbers.
5. **Zero-Dependency Micro-Charts (Real Data Only)**
   - Choose the smallest chart that answers the question, coloring **only the focused window** and leaving the rest neutral muted grey:
     - **Activity over time → Dot Matrix SVG**: columns of `r=2` circles (`7px` grid), highlight `[from, to]` in `var(--chart-2)` / `var(--accent)`, rest `var(--border)`.
     - **Single series with peak → Tick Bar SVG**: crisp `2px` vertical `<line>` ticks (`vector-effect="non-scaling-stroke"`), highlight active range, rest `var(--border)`.
     - **Progress / share of whole → Precision Progress Bar (`.stoa-bar` / `.stoa-bar-lg`)**: `5px` thin on cards or `15px` thick on stat cards with an inner start notch marker and explicit text value alongside.

### Step 4: Pre-Delivery Audit Checklist

Before presenting the redesign (or publishing via `publish_artifact`), verify:

- [ ] Every item from the Step 1 inventory is present with identical values
- [ ] Zero card-inside-card nesting; every gap sits on the spacing scale
- [ ] Exactly one primary CTA leads each view
- [ ] Squint test: primary metrics/headings jump out first
- [ ] Body & badge contrast >= 4.5:1 in both Light and Dark mode; status never relies on color alone
- [ ] Focus-visible ring works on every interactive control; responsive down to `360px` width

Summarize the result in 3–5 concise `Before → After` lines with the design reason for each change, plus any source anomalies or removed duplicates.

Request:
