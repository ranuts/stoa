---
name: agent-ui
command: /agent-ui
label: AI Agent & Mobile UX Patterns
labelZh: AI Agent 与移动端交互模式
description: Design and build high-craft AI Agent interfaces (desktop & mobile) with zero-layout-shift streaming, openOnError tool traces, context breakdowns, HITL approvals, and catch-up recaps
descriptionZh: 构建专业级 AI Agent 桌面与移动端界面：零布局抖动流式回答、报错自动展开工具链、上下文构成可视化、人在回路审批与移动端离线汇总
---
Apply proven AI-agent UI & mobile interaction patterns (distilled from `affectUI` + Stoa × Ranui craft) when designing or implementing AI chat, autonomous agent dashboards, tool timelines, or mobile companion screens.

### 1. Zero-Layout-Shift Streaming (`Streaming Without Jump`)

- **Grow downward only**: keep status lines, thinking disclosures, and surrounding chrome at fixed heights so live text never shoves the reader's eye upward or downward.
- **Place settled add-ons below prose**: mount changed-file summaries, source cards, and reply action bars *underneath* the streamed body (or in pre-reserved space), never above finished prose.
- **Never fight user scroll**: follow the stream only while the reader is anchored near the bottom; the moment they scroll up, pause auto-follow and surface a quiet "Jump to latest" button.
- **Keep unfinished Markdown calm**: render unclosed code fences or tables in a stable container until their closing token arrives so layout geometry doesn't snap mid-stream.
- **Zero-cost history (`still` on mount)**: completed historical turns ("Thought for 6s", settled tool groups) must mount static with zero entrance animations or layout measurements so 100+ turn threads scroll smoothly.

### 2. Tool Calls & Process Transparency

- **One readable line per call**: `[status dot] [icon] [verb] [concise target] [duration]` — hide raw JSON arguments and outputs behind click-to-expand.
- **`openOnError` state machine**: keep healthy/running calls collapsed, **auto-expand any failed tool call** so the error message and retry button are immediately visible, respect manual user toggles, and auto-fold back if a retry succeeds.
- **Group collapse**: fold multi-tool bursts into a single summary line (`Used 3 tools · 2.4s`), expanding cleanly on demand.
- **Sub-agent & trace escalation**: use a compact single-line timeline for 1–5 sequential calls; switch to a swimlane / branching tree / waterfall only when parallel sub-agents or latency/cost debugging matter.

### 3. Context Window Transparency (Actionable, Not Raw Token Counts)

- Show context usage as a **percentage of the window** (not bare `"84,213 tokens"`), and when expanded break it into recognizable buckets: **System instructions · Connected tools · Memory · Attached files · Conversation**.
- Put the **fix right next to the warning**: one-click file detach and one-click context compaction that reports how much room was freed.
- Keep **long-term Memory** editable in its own dedicated surface rather than mixed into ephemeral chat turns.

### 4. Human-in-the-Loop (HITL) & Decision Queues

- **Exact target first**: before an agent acts, show the exact command, file path, or destination — never a vague "Allow agent to continue?".
- **Left-rail interrupt bands**: visually distinguish pending approvals (amber `border-l-2`), destructive actions (red `border-l-2`), and clarifying questions (neutral/accent `border-l-2`) without nesting extra modal cards.
- **Confirm → pause → fold**: in multi-decision inboxes, briefly confirm a resolved item (~1s) before folding it away and advancing focus to the next pending decision; provide **Undo** wherever an action is reversible.

### 5. Mobile Companion Patterns (One-Handed Agent Control)

- **Sort by "Who Needs You"**: place waiting approvals and questions at the top of mobile lists, allowing direct inline reply or one-tap jump without deep navigation.
- **Catch Up recap**: when returning from background, summarize in one sentence what finished, what failed, and what is waiting — with inline Retry / Answer actions.
- **Live View + Handoff**: when watching a remote desktop or simulator, stream live actions with a clear control indicator and let the user tap to take over and hand back seamlessly.
- **Touch scrubbing & 44pt targets**: support finger scrubbing over compact activity bars/sparklines and keep every interactive row/button `>= 44pt` tall.
- **Dual-theme & reduced motion**: every component must support Light & Dark Ranui CSS variables (`var(--background)`, `var(--secondary)`, `var(--border)`, `var(--foreground)`, `var(--muted-foreground)`) and disable non-essential motion under `prefers-reduced-motion: reduce`.

Request:
