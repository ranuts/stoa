# Desktop LLM Router Upgrade: Gateway Virtual Aliases/Failover, Inline Auto-Router Picker & Workbench UX Polish

**Date:** 2026-12-25

## Highlights

- **Batch 1 — Desktop Multi-Model LLM Router & Local Gateway**:
  - **Local AI Gateway Router Engine (`src/gateway.ts`, `src/gateway-script.ts`, `src/controllers/lifecycle-controller.ts`)**:
    - Added live stdin IPC hot-reload (`pushGatewayRouterConfig`) so changing active cloud model, keys, Auto-Router, or Failover order updates the running gateway without restarting.
    - Advertised virtual router aliases (`stoa/auto`, `stoa/fast`, `stoa/code`, `stoa/reasoning`) on `/v1/models`, added automatic external model alias mapping (`claude-*` → active OpenAI-compatible upstream model for Claude Code / Cursor), and added automatic 429/502/503/504 failover across configured backup candidates.
  - **Independent Local Gateway Start & IDE Snippets (`src/components/settings/NetworkTab.tsx`)**:
    - Removed the 5G Relay prerequisite when starting Local AI Gateway so desktop developers can start `127.0.0.1:11435` for Claude Code / Cursor immediately without configuring a 5G Relay.
    - Always surfaced the Developer Local API card on Desktop (with inline Start button when offline, `stoa/auto` Cursor/OpenAI snippet, and explicit token indicator on Claude Code copy).
  - **Inline Auto-Router & Searchable Model Switcher (`src/components/Composer.tsx`, `src/components/ComposerPopovers.tsx`, `App.tsx`)**:
    - Added `✨` Auto-Router indicator and `<Tooltip>` to the Desktop model pill (plus tooltips on `+`, Mic, and Send/Stop).
    - Added a search/filter input (`Escape` to close, `Enter` to select) and pinned **Auto-Router** toggle row at the top of the inline model switcher, lifting the 4/6 truncation caps and showing live provider health/cooldown status.
  - **Accurate Routing Attribution & Persistent Provider Pool (`src/types.ts`, `src/provider-pool.ts`, `src/agent-runner.ts`, `src/components/MessageList.tsx`)**:
    - Tracked actual resolved `modelName`, `routeReason`, and `failoverFrom` across Auto-Router switches and mid-stream failovers, persisting them on messages and displaying subtle `✨` / `↪ failover` badges with tooltips in the message footer.
    - Persisted `provider-pool` daily usage & cooldowns to `Storage`, added reactive `providerHealthVersion` signal & `resetProviderCooldown()`, and excluded subscription CLI backends (`claude-cli`/`codex-cli`/`gemini-cli`) and `local-gateway` from paid cloud spend estimates.
- **Batch 2 — Desktop Workbench Ergonomics & Visual Polish**:
  - **`FailoverChainCard.tsx` & `ModelsTab.tsx`**: Kept cooling-down backups visible with amber `Cooldown Xs · Reset` buttons and latency badges, fixed `visibleCloudProviders().length - 1` border-bottom bug, added `Show all N` expansion beyond 12 models, replaced `▲`/`▼` text with `<Icon>`, and added dark-mode contrast variants (`dark:text-emerald-400` / `dark:text-amber-400`) across `ModelsTab`, `CliBackendsCard`, and `NetworkTab`.
  - **Keyboard & Micro-Interaction Fixes**: Fixed `⌘M` window-minimize collision in `shortcuts.ts` fallback, added `⌘⇧L` (Quick Model Switcher) & `⌘⇧B` (Workspace Dock) + localized notices + updated `ShortcutsCard.tsx`, added `Esc`/`⌘Enter` to `MessageList` inline editor, added `Esc` to exit `Sidebar` multi-select, changed `TopBar` title rename to double-click (matching Sidebar) + localized sidebar tooltip, fixed `WorkspacePanel` `copyArtifactTimer` leak on unmount, and gated `EngineDrawer` `pt-10` to macOS only.

## Affected Files

- `src/types.ts`
- `src/provider-pool.ts`
- `src/agent-runner.ts`
- `src/gateway.ts`
- `src/gateway-script.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/controllers/shortcuts.ts`
- `src/components/Composer.tsx`
- `src/components/ComposerPopovers.tsx`
- `src/components/MessageList.tsx`
- `src/components/TopBar.tsx`
- `src/components/Sidebar.tsx`
- `src/components/WorkspacePanel.tsx`
- `src/components/EngineDrawer.tsx`
- `src/components/settings/NetworkTab.tsx`
- `src/components/settings/FailoverChainCard.tsx`
- `src/components/settings/ModelsTab.tsx`
- `src/components/settings/CliBackendsCard.tsx`
- `src/components/settings/ShortcutsCard.tsx`
- `App.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: passed
- `bun scripts/test-gateway-e2e.ts`: passed
- `nsh check`: passed
- `nsh test`: passed
- `bash scripts/package-macos.sh`: rebuilt and relaunched `/Applications/Stoa.app`
- `nsh package --target android --abi arm64-v8a`: rebuilt `.nsh/out/Stoa.apk`
