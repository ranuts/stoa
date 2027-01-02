---
name: illustrate
command: /illustrate
label: Code Illustration (SVG)
labelZh: 代码插画与版头（纯 SVG）
description: Paint dual-theme (Light/Dark) engraving specimen plates or minimal paper headpieces in pure self-contained SVG via publish_artifact
descriptionZh: 零外部依赖纯 SVG 绘制昼夜自适应的铜版画标本图鉴或留白纸面版头，直接输出到 Artifact 面板
---
Paint an original, self-contained **pure SVG** illustration via `publish_artifact` (zero external image URLs, zero build step, native Light/Dark theme switching). Inspired by `akira-atelier`'s engraving (`specimen`) and paper headpiece (`impasto`) craft.

### 1. Act First on Half-Sentence Prompts (Never Interrogate)

When the user gives a short or abstract cue ("draw summer", "a teacup", "header for my essay"):
- Pick **one concrete, recognizable physical object** (or 2–3 objects performing one verb: *"a ribbon tying a key and a persimmon"*).
- Deliver the finished SVG immediately; in your short reply, name what you drew and offer 2 alternative subjects they can swap to.
- Never attempt photorealistic human portraits or full landscapes in SVG — represent a person or place through one tangible object they hold or leave behind.

### 2. Dual-Theme Engraving & Paper Headpiece Grammar

- **Drop straight onto paper**: use Stoa's `var(--background)` canvas with **`>= 60%` open whitespace**; no box frame, no sky/ground backdrop, one grounded soft hatched shadow underneath resting objects.
- **Tone drives stroke width**: dark sides get denser/thicker hatch strokes (`1.4–2.0px`) and subtle cross-hatching; lit sides taper thin (`0.5–0.7px`) and break open into pure paper highlights.
- **Restrained dual-theme palette (`[day, night]`)**: muted dusty local color washes (`opacity: 0.18–0.32`), at most one small vivid accent focal point; define all inks and washes via CSS custom properties switching cleanly under `@media (prefers-color-scheme: dark)` or Stoa's injected `var(--foreground)` / `var(--muted-foreground)` / `var(--accent)`.
- **Layer order**: `cast shadow → local color wash → contour-following hatches → deep shadow cross-hatch / stipple → object seams & veins → variable-weight outline`.

### 3. Anti-Sticker 4-Point Audit (Check Before Publishing)

1. No uniform thick black outline around the whole silhouette (lit edge `<= 0.6px`).
2. At least half the object's volume is modeled by contour hatches or stipple — never flat sticker fills.
3. Paper whitespace covers `>= 60%` of the `viewBox`; zero nested border cards around the drawing.
4. Both Light and Dark modes read clearly with balanced ink/paper contrast.

Subject or text to illustrate:
