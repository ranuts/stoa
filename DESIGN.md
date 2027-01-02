# Stoa Design System (`DESIGN.md`)

Authoritative visual, layout, and interaction constitution for every `ranuts/stoa` surface:
Desktop (macOS, Windows, Linux), Mobile (iOS, Android), Web Workbench (`apps/site`), and Interactive Artifacts.

Inspired by **macOS 27 Tahoe Liquid Glass HIG**, **Claude Desktop**, **Linear**, **Arc**, and **Artideck** (`Pick → Comment → Verify`).

---

## 1. Aesthetic Philosophy: Translucent Glass Frame + Calm Editorial Surface

Stoa separates **chrome** from **content** into three deliberate elevation tiers:

1. **Tier 0 — Native Glass Shell (Outer Frame & Sidebar)**
   - **macOS**: `<Window backdrop="sidebar" />` + `bg-transparent` outer shell so wallpaper depth refracts cleanly without milky wash.
   - **Windows 11**: `backdrop="sidebar"` + `bg-sidebar/55` (Mica/Acrylic bleed).
   - **Linux**: solid `bg-sidebar` fallback.
   - **iOS 26+ / Android 13+**: floating Liquid Glass chrome (`TopBar`, `Composer` capsule, `BottomSheet`, `RemoteScreen` HUD) over a crisp solid reading feed.
2. **Tier 1 — Floating Elevated Reading Cards (Main Canvas & Side Docks)**
   - Content cards (`TaskWorkbench`, `WorkspacePanel`, `SourcesDrawer`, `EngineDrawer` detail) float inside the glass shell with `rounded-2xl`, subtle specular edge (`border-white/60 dark:border-white/10`), and generous `8px` gutters.
   - Reading backgrounds are high-contrast and calm: **Warm Alabaster Paper** (`#fcfcfa`) in Light mode and **Smoked Obsidian** (`#141519`) in Dark mode.
3. **Tier 2 — Interactive Liquid Glass Controls & Overlays**
   - Top-bar pill clusters, segmented tab controls, active sidebar pills, scroll-to-bottom FABs, popovers, and context menus use `nsh 0.12.0`'s native `glassEffect: "regular"` / `"regular interactive"` with `backdropFilter: "blur(...)"` fallback.

---

## 2. Color Tokens & WCAG Contrast Red Lines

Defined in `apps/stoa/nsh.json` and mechanically enforced by `apps/stoa/src/theme-contrast.test.ts` (**minimum 4.5:1** for all text on every surface):

| Role | Light (Warm Paper) | Dark (Smoked Obsidian) | Usage |
| --- | --- | --- | --- |
| `background` | `#fcfcfa` | `#141519` | Primary reading canvas |
| `card` | `#ffffff` | `#1a1b20` | Elevated dock cards, composer, grouped settings |
| `secondary` | `#f4f3ef` | `#22242a` | Inset subcards, tool timelines, code headers |
| `muted` | `#ecebe6` | `#2a2c34` | Segmented tracks, hover fills, chips |
| `foreground` | `#0f1115` | `#f4f5f7` | Primary text |
| `muted-foreground` | `#5c6066` | `#9ca2ad` | Secondary labels, metadata |
| `accent` | `#2554bc` | `#6e9bff` | Primary interactive highlight, running dots, focus rings |
| `destructive` | `#c20f0f` | `#f56868` | Errors, stop/delete actions |
| `border` | `#e4e3dd` | `#2b2d35` | Hairline dividers |

---

## 3. Spatial Grid & Cross-Platform Alignment Invariants

- **Unified Desktop Top Chrome**: Always `h-11` (`44px`), matching `<Window titleBar={{ style: "hidden", height: 44 }} />` so macOS traffic lights (`y = 22px` center) align horizontally with every header control across all columns.
- **Dynamic OS Window-Button Insets**: Never hardcode `pl-20` or ignore right-side caption buttons. Always read reactive `titleBarInsets()` (`titleBar().left` & `titleBar().right`) so:
  - macOS clears traffic lights on the left and collapses cleanly in Full Screen (`left === 0`);
  - Windows & Linux clear Min/Max/Close caption buttons on the right (`right > 0`) on whichever column touches the window's right edge.
- **Unified Card Top & Bottom Baselines**:
  - Sidebar search bar, Center Canvas top edge, and Right Dock top edge all start at exact `y = 44px`.
  - All floating cards terminate flush above the `h-7` (`28px`) bottom `StatusStrip` (or `pb-2` in Settings / secondary windows).
- **Mobile Touch & Safe-Area Rules**:
  - Every interactive touch target on iOS/Android is `>= 44×44pt` (`w-11 h-11` / `min-h-11`).
  - Every full-screen page, drawer, sheet, and modal applies `safeArea().top`, `safeArea().bottom`, **and** horizontal `safeArea().left / right` for landscape notches/Dynamic Island.
  - Narrow-phone floor is **360px**: no horizontal clipping or crushed single-row toolbars at `360px`.
- **Motion**: Prefer `nsh 0.12.0` native `spring(360, 32)` for pane/panel transitions and `createMotion` for sheet/popover entrances; respect system reduced-motion settings.

---

## 4. Visual Artifacts Loop (`Pick → Comment → Verify`)

Stoa treats Artifacts as **interactive decision surfaces**, not dead read-only HTML:

- **Bidirectional Bridge**: `ArtifactPreview` injects `window.stoa` (`submit`, `pick`, `comment`, `verify`) over `<WebView onMessage>` so clicking an option or submitting a review inside an Artifact sends structured feedback directly back to the active conversation.
- **Pin-Comment Overlay**: Users can toggle **Annotate** on any HTML/SVG/Mermaid preview, click any rendered element, attach a short comment, and send the element context + note back to the assistant.
- **Standard Interactive Formats** (documented in `apps/stoa/skills/visual-artifacts/SKILL.md`):
  1. **Artboard** — 2–3 side-by-side UI/flow options with a recommended badge and one-click Pick + Submit.
  2. **Interactive Bench** — Live sliders/toggles tuning motion, layout, or parameters with Submit values.
  3. **Slides** — Clean keyboard-navigable decks in Light/Dark theme.
  4. **Verify Report** — Acceptance checklist with per-claim Pass / Reject feedback.

---

## 5. Strict Visual Anti-Patterns (Never Do These)

1. **Never paint `/80`–`/95` opaque backgrounds on top of `glassEffect`** on macOS/iOS/Android — `glassEffect` renders *behind* `backgroundColor`, so heavy fills bury Apple Liquid Glass refraction and edge highlights.
2. **Never mount a transparent full-window overlay on top of a visible workbench** — hide the underlying workbench (`visibility: "hidden", pointerEvents: "none"`) while preserving scroll/terminal state so zero text ghosts through.
3. **Never use Tailwind JIT arbitrary bracket syntax (`[...]`)** — standard Tailwind tokens only (`scripts/verify-quality.ts` mechanically rejects arbitrary brackets).
4. **Never use `window.prompt` / `window.confirm` in Web Workbench** — use inline editors or in-modal confirmation states.
5. **Never hardcode raw `#fff`/`#000` inside Artifact HTML** — always consume Stoa's injected CSS variables (`var(--background)`, `var(--card)`, `var(--foreground)`, `var(--accent)`, `var(--border)`).
