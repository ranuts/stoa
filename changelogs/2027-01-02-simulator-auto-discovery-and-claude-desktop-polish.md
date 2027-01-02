# 2027-01-02 — Automatic Agent Simulator Discovery & Claude Desktop UX Polish

## Highlights

- **Zero-config agent self-discovery for local simulators**:
  - Default-enabled `simulatorEnabled` on desktop (`storage.ts`, `useAppStore.ts`) while preserving full `readonly` filtering (read-only tools only) and `ask`-mode HITL approval gating for every mutating simulator action (`boot_device`, `launch_app`, `tap`, `swipe`, `type_text`, `press_button`).
  - Upgraded `selectToolsForTurn()` (`apps/stoa/src/harness/tools/schema.ts`) to route `sim__*` tools independently of the generic `LOCAL_MODEL_MCP_TOOLS` cap: cloud models always receive all 9 `sim__*` tools (stable KV prefix + proactive discovery), while local models attach all 9 `sim__*` tools on mobile/simulator prompt cues (`SIMULATOR_HINT_RE`) or whenever a local simulator is already booted (`simulatorActive`).
  - Added static KV-cache-safe capability guidance in `buildStaticSystemPrompt()` (`apps/stoa/src/harness/turn-prompts.ts`) whenever `sim__*` tools are active, teaching the agent to proactively discover, boot, inspect (`sim__describe_ui`), interact, and visually verify (`sim__screenshot`).
  - Refined `callSimulatorTool()` auto-open trigger so `sim__list_devices` only opens the desktop preview dock when a booted simulator exists, while all boot/inspect/screenshot/interaction calls immediately open the live WYSIWYG preview pane.
- **Claude Desktop-aligned interactive design & chat ↔ preview handoff**:
  - Registered all 9 `sim__*` tools in `apps/stoa/src/harness/tools/registry.ts` with `monitor` icons, localized verbs (`en.json` & `zh-CN.json`), smart argument summaries (`target`, `bundleId`/`url`/`appPath`, coordinate percentages), and plain-language HITL approval prompts (`approval-text.ts`).
  - Added a Claude Desktop-style **Live Simulator Preview Card** in `TurnView.tsx` (matching Artifact cards) plus inline `"View"` / `"查看"` shortcuts on `sim__*` rows in `ToolActivityTimeline.tsx`, enabling one-click jump to the right-dock Simulator preview pane.
  - Redesigned `SimulatorTab.tsx` to match Claude Desktop's calm, canvas-first Preview language: minimal single-row header with live status pill and card popover device picker, framed hardware bezel (`rounded-3xl` + `shadow-md`) on a calm `bg-secondary/40` stage, floating AI status pill with `<LiveDot />`, clean pill hardware controls, and a composer-matched rounded input bar with a circular `arrow-up` send button.

## Affected Files

- `apps/stoa/src/storage.ts`, `apps/stoa/src/store/useAppStore.ts`, `apps/stoa/src/simulator.ts`
- `apps/stoa/src/harness/tools/schema.ts`, `apps/stoa/src/harness/tools/registry.ts`, `apps/stoa/src/harness/turn-prompts.ts`, `apps/stoa/src/harness/agent-runner.ts`, `apps/stoa/src/controllers/turn-controller.ts`
- `apps/stoa/src/components/workspace/SimulatorTab.tsx`, `apps/stoa/src/components/WorkspacePanel.tsx`, `apps/stoa/src/components/ToolActivityTimeline.tsx`, `apps/stoa/src/components/TurnProcessView.tsx`, `apps/stoa/src/components/task/TurnView.tsx`, `apps/stoa/src/components/task/approval-text.ts`, `apps/stoa/App.tsx`
- `apps/stoa/locales/en.json`, `apps/stoa/locales/zh-CN.json`, `apps/stoa/src/simulator.test.ts`

## Verification

- `bun run verify:all` (12/12 passing, including new `selectToolsForTurn`, `buildStaticSystemPrompt`, `describeToolCall`, and `approvalQuestion` tests for `sim__*`).
