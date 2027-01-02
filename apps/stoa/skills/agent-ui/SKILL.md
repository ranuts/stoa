---
name: agent-ui
command: /agent-ui
label: AI Agent & Mobile UX Patterns
labelZh: AI Agent 与移动端交互模式
description: Build desktop & mobile AI agent UIs with zero-layout-shift streaming, openOnError tools, context breakdowns, and HITL flows
descriptionZh: 构建桌面与移动端 AI Agent 界面：零抖动流式回答、报错自动展开工具链、上下文构成拆解、人在回路审批与移动端伴侣体验
---
Design or build AI-agent interfaces (chat, tool timelines, approvals, context meters, mobile companions) using production-proven interaction patterns (`affectUI` + Stoa × Ranui).

### 1. Zero-Layout-Shift Streaming

- **Grow downward only**: keep status lines and thinking headers at fixed height; place changed-file summaries, sources, and action bars *below* streamed prose so settling never pushes text around.
- **Never fight user scroll**: auto-follow only while anchored at bottom; on upward scroll, pause following and show a floating "Jump to latest" button.
- **Stable unfinished Markdown**: keep unclosed code fences/tables in a fixed box until closing tokens arrive.
- **Zero-cost history (`still` on mount)**: already-settled historical turns ("Thought for 6s", past tool runs) mount static with zero entrance animation or layout measurement.

### 2. Tool Calls & `openOnError` State Machine

- **1-line summary**: `[status dot] [icon] [verb] [short target] [duration]`; keep raw JSON args/outputs behind click-to-expand; fold multi-tool bursts (`Used 3 tools · 2.4s`).
- **`openOnError`**: keep healthy calls collapsed, **auto-expand failed calls** (`status === "error"`), respect manual user toggles, and auto-fold back on retry success:

```ts
const open = manualOverride !== undefined ? manualOverride : status === "error";
```

- Escalate to trees/waterfalls only when parallel sub-agents or latency/cost debugging require it.

### 3. Actionable Context Window & HITL

- Show context as `%` of window (not raw `"84,213 tokens"`), broken down by **System · Tools · Memory · Files · Chat**, with one-click file detach and one-click Compact reporting freed space.
- Show the **exact command, file path, or target** before executing; separate approvals (amber `border-l-2`), destructive runs (red `border-l-2`), and questions (primary/accent `border-l-2`) as flat left-rail bands with **Undo** wherever reversible.

### 4. Mobile Companion Ergonomics (`>= 44pt`)

- Sort lists by **"Who needs you"** first (waiting approvals/questions at top with inline reply or 1-tap jump).
- Provide a 1-sentence **Catch Up** recap after returning from background (completed / failed / waiting).
- Support **Live View + tap-to-take-control** for remote computer/simulator tasks, touch scrubbing on compact activity bars, dual Light/Dark Ranui variables, and `prefers-reduced-motion`.

Request:
