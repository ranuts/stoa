# Stoa Design System (`DESIGN.md`)

Authoritative visual, layout, and interaction constitution for every `ranuts/stoa` surface:
Desktop (macOS, Windows, Linux), Mobile (iOS, Android), Web Workbench (`apps/site`), and Interactive Artifacts.

Built on **Ran Design (`ranui` v1.0.0 Graphite tokens)**, **macOS 27 Tahoe / iOS 26 Liquid Glass HIG**, **Linear**, **Zed**, and **Artideck** (`Pick → Comment → Verify`).

---

## 1. Aesthetic Philosophy: macOS Liquid Glass Outer Shell × Pure Flat Ranui Inner Sheet

Stoa separates **translucent outer chrome** from **crisp flat reading sheets** while maintaining strict anti-nesting restraint:

1. **Desktop — macOS Liquid Glass Outer Frame / Cross-Platform Hairline Pro**
   - **macOS (26/27+)**: Native `<Window backdrop="sidebar">` shines through the transparent outer shell (`desktopShellClass("macos")`), interactive Liquid Glass topbar clusters, active nav/tab pills, and floating Jump-to-Latest FAB (`GLASS_PILL_STYLE`). Inside that luminous frame sits **ONE** elevated Ranui Graphite reading sheet (`glassCanvasCardClass("macos")` with razor-sharp `border-border/85 dark:border-white/12 shadow-md`) and an optional matching right inspector dock (`glassDockCardClass("macos")`).
   - **Windows / Linux**: Flush Hairline Pro split with `1px` hairline dividers (`border-border`), neutral Graphite canvas (`#ffffff` light / `#0a0a0b` dark), and subtle sidebar (`#f7f7f8` / `#111113`).
   - Reactive native OS window chrome (`titleBarInsets()`) so macOS traffic lights (left), Windows 11 caption controls (right), and Linux GTK buttons each feel 100% native.
   - **Zero card-inside-card nesting**: inside the reading canvas and Settings sheet, rows, thread items, tool timelines, and diff blocks sit directly on the sheet separated by `1px` hairlines and `16–32px` whitespace rhythm — never boxed inside boxes.
2. **Mobile — Floating Liquid Glass Companion (iOS 26+ / Android 13+)**
   - Unified 3-capsule Liquid Glass TopBar (`glassMobilePillClass()`), floating Liquid Glass Composer, and 24–28px rounded Glass BottomSheets (`WorkSheet`, `Notifications`, `RemoteModelSheet`) over a solid, high-contrast Ranui reading feed.
   - Dark surfaces (`MobileRemoteHub`, `RemoteScreenModal`) align directly to Ranui Dark (`#0a0a0b` / `#111113` / `#18181b`) with monochrome white primary CTAs.
3. **Monochrome Primary Emphasis**
   - Primary CTAs are **monochrome** (`#111113` with `#ffffff` ink in Light; `#ededef` with `#0a0a0b` ink in Dark).
   - Accent blue (`#084ec0` light / `#5b9dff` dark) is reserved strictly for links, active indicators, citation badges, and focus rings — never overused as loud fills on every button.

---

## 2. Color Tokens & WCAG Contrast Red Lines (`ranui` v1.0.0 Aligned)

Defined in `apps/stoa/nsh.json` and mechanically enforced by `apps/stoa/src/theme-contrast.test.ts` (**minimum 4.5:1** for all text on every surface):

| Role | Light (Ranui Graphite) | Dark (Ranui Graphite) | Usage |
| --- | --- | --- | --- |
| `background` | `#ffffff` | `#0a0a0b` | Primary reading canvas |
| `card` | `#ffffff` | `#18181b` | Elevated surfaces, popovers, dark sheets |
| `secondary` | `#f7f7f8` | `#1c1c20` | Subtle zones, code slabs, HITL wash |
| `muted` | `#f0f0f2` | `#232328` | Selected nav wash, segmented tracks |
| `foreground` | `#111113` | `#ededef` | Primary text & monochrome primary CTA |
| `muted-foreground` | `#55555e` | `#a1a1aa` | Secondary labels, metadata |
| `accent` | `#084ec0` | `#5b9dff` | Links, focus rings, running dots, active indicators |
| `destructive` | `#c80d2b` | `#ff676d` | Errors, stop/delete actions, diff removals |
| `border` | `#e4e4e8` | `#26262b` | `1px` hairline dividers |
| `sidebar` | `#f7f7f8` | `#111113` | Desktop navigation sidebar |

---

## 3. Spatial Grid, Typography & Cross-Platform Invariants

- **Unified Desktop Top Chrome**: Always `h-11` (`44px`), matching `<Window titleBar={{ style: "hidden", height: 44 }} />` so macOS traffic lights (`y = 22px` center) align horizontally with every header control across all columns.
- **Dynamic OS Window-Button Insets**: Always read reactive `titleBarInsets()` (`titleBar().left` & `titleBar().right`) so macOS clears traffic lights on the left (collapsing to `0` in Full Screen), while Windows and Linux clear right-side caption controls on whichever column touches the right edge.
- **4px Spacing Scale & Alignment Spines**: `4px` inside one control, `8px` between related controls, `16px` between groups, `24–32px` between major regions. CJK running prose uses generous leading (`~1.7`); all numeric metrics (`tok/s`, `%`, timers, diffs) use `tabular-nums`.
- **Mobile Touch & Safe-Area Rules**:
  - Every interactive touch target on iOS/Android is `>= 44×44pt` (`w-11 h-11` / `min-h-11`).
  - Every full-screen page, drawer, sheet, and modal applies `safeArea().top`, `safeArea().bottom`, **and** horizontal `safeArea().left / right`.
  - Narrow-phone floor is **360px**: zero horizontal clipping or crushed single-row toolbars at `360px`.

---

## 4. Restrained Motion & Micro-Interaction Craft (`/motion`)

Guided by `apps/stoa/skills/ui-motion/SKILL.md`:

- **Critically-damped curves (no wobble on tools)**: `200ms cubic-bezier(0.2, 0, 0, 1)` (`--ease-standard`), `140ms cubic-bezier(0.33, 0, 0.15, 1)` (`--ease-snappy`), and native `nsh` `spring(360, 32)` for pane/sheet transitions. Never animate theme color switches or use `transition: all`.
- **Native `nsh` safe patterns**: Breathing `LiveDot` for active execution, discrete opacity-stepped rows for live Reasoning Peek, `CopyCheckPill` for immediate copy confirmation, and `tabular-nums` for live metrics (`tok/s`, context `%`, download progress).
- **Reduced motion first**: Respect `prefers-reduced-motion` everywhere (disable travel/spring motion; fall back to instant or short opacity fade).

---

## 5. Visual Artifacts Loop (`Pick → Comment → Verify`)

Stoa treats Artifacts as **interactive decision surfaces**, not dead read-only HTML:

- **Bidirectional Bridge**: `ArtifactPreview` injects `window.stoa` (`submit`, `pick`, `comment`, `verify`) over `<WebView onMessage>` with a per-render nonce and user-activation gate.
- **Multi-Pin Batch Review Overlay**: Users can toggle **Annotate** on any HTML/SVG/Mermaid preview, drop numbered review pins (`1, 2, 3`) across multiple elements, and submit all critiques together in one structured prompt.
- **Standard Interactive Formats** (documented in `apps/stoa/skills/visual-artifacts/SKILL.md`): Artboard, Interactive Bench, Slides Deck, and Verify Report.

---

## 6. Strict Visual Anti-Patterns (Never Do These)

1. **Never nest cards inside cards**: reach for whitespace, alignment spines, weight, and `1px` hairlines before adding another border or elevated box.
2. **Never paint `/80`–`/95` opaque backgrounds on top of `glassEffect`** on macOS/iOS/Android — `glassEffect` renders *behind* `backgroundColor`, so heavy fills bury Liquid Glass refraction.
3. **Never mount a transparent full-window overlay on top of a visible workbench** — hide the underlying workbench (`visibility: "hidden", pointerEvents: "none"`) while preserving scroll/terminal state so zero text ghosts through.
4. **Never use Tailwind JIT arbitrary bracket syntax (`[...]`)** — standard Tailwind tokens only (`scripts/verify-quality.ts` mechanically rejects arbitrary brackets).
5. **Never use `window.prompt` / `window.confirm` in Web Workbench** — use inline editors or in-modal confirmation states.
6. **Never hardcode raw `#fff`/`#000` inside Artifact HTML** — always consume Stoa's injected CSS variables (`var(--background)`, `var(--card)`, `var(--foreground)`, `var(--accent)`, `var(--border)`, `--ok-bg`/`--ok-fg`, `--wait-bg`/`--wait-fg`, `--bad-bg`/`--bad-fg`).
7. **Status tags are rectangular (`4px` radius), never pill-shaped buttons** — use `rounded` (`4px`) / `.stoa-pill` for read-only status badges with both color and label text so they never visually compete with clickable buttons.
8. **Data fidelity & one primary CTA per view** — never fabricate placeholder metrics or duplicate actions at equal visual weight; pair real data with minimal inline micro-charts (dot matrix, tick sparklines, `.stoa-bar`) where only the active window carries accent color.
9. **Agent runtime craft (`openOnError`, zero layout shift, `still` history)** — stream answers downward without shifting settled prose above, never fight upward user scroll, auto-expand failed tool calls until manually toggled (auto-folding on recovery), and skip entrance/measurement overhead on already-settled historical turns.
