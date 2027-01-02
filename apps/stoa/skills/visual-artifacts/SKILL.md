---
name: visual-artifacts
command: /design
label: Visual Design & Artboard
labelZh: 视觉方案与交互画板
description: Generate Artideck-style interactive Artboards, Benches, Slides, or Verify reports wired to window.stoa feedback
descriptionZh: 生成可点选对比的 Artboard 方案画板、交互调参台、演示幻灯片或验收报告，支持一键提交反馈回对话
---
Use `publish_artifact` to present UI options, interactive parameter benches, slide decks, or verification reports visually (`Pick → Comment → Verify`). Skip when the user asks to refactor existing code in place (use `/unslop` or `/motion` instead).

On short or open-ended prompts, **never interrogate with a wall of questions**: build one concrete visual artifact immediately with your best recommended option marked, and let the user pick or steer from the board.

### 1. Pick One Format

- **Artboard**: 2–3 visual options side by side, mark one `Recommended` with a 1-sentence rationale, selectable cards + optional note + monochrome `Submit Choice` CTA.
- **Bench**: live sliders/toggles updating a preview in real time + `Send Settings to Stoa` CTA.
- **Slides**: keyboard-navigable (`←`/`→`) slides with slide counter (`tabular-nums`).
- **Verify**: per-item `Pass` / `Reject (+ note)` toggles + `Submit Review` CTA.

### 2. Wire `window.stoa` Feedback (Required)

```js
btn.onclick = () => {
  window.stoa?.pick(selectedTitle, noteInput.value.trim()); // or window.stoa?.submit(summary)
  btn.textContent = "Sent to Stoa ✓";
  btn.disabled = true;
};
```

### 3. Stoa × Ranui Standards

- Style exclusively with Stoa's injected CSS vars (`--background`, `--card`, `--secondary`, `--foreground`, `--muted-foreground`, `--border`, `--accent`, `--primary`, `--primary-foreground`, `--ok-bg`/`--ok-fg`, `--wait-bg`/`--wait-fg`, `--bad-bg`/`--bad-fg`, `--chart-1`..`--chart-6`) and motion tokens (`--ease-standard`, `--duration-fast`, `--duration-base`).
- Zero card-inside-card nesting; one monochrome primary CTA (`--primary`) per view; `4px` status tags (`.stoa-pill`), `tabular-nums` (`.tabular`, `.stoa-stat-num`), precision bars (`.stoa-bar`), text `>= 12px`, responsive down to `360px`, zero placeholders, reuse the same `id` across revisions.

Request:
