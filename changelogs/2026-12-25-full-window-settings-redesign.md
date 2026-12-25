# 2026-12-25 · Full-Window Settings View Redesign (Claude Desktop / Linear Style)

## Design & IA Rationale

Benchmarked against **Claude Desktop**, **Linear**, **Cursor**, **Raycast**, and **macOS Sequoia**, heavy AI workbenches with model management, MCP registries, and system permissions outgrow small `720×540` centered modals. We replaced the cramped modal sheet with a **Full-Window Settings View** and reorganized 42 settings from 5 unbalanced tabs (7:1 density skew) into **2 groups × 6 balanced tabs**:

- **WORKBENCH**: `General`, `Assistant` (merges Persona + Memory + Custom `/Skills` + Local RAG), `Models` (unified Active Route + `Auto-Route` + Local GGUF + Cloud/OpenRouter/Failover), `Connectors`
- **SYSTEM**: `Privacy & Access` (Agent Permissions + macOS TCC + Local Gateway & Mobile Bridge), `Runtime & Engine` (first-class Runtime Dependencies + inference tuning + KV snapshots)

## Highlights

- **Full-Window Settings Shell (`src/components/EngineDrawer.tsx`)**:
  - Replaced the modal overlay with a full-window view featuring a `w-60` left Settings rail (matching the chat sidebar's exact width and macOS traffic-light clearance), a top `← Back to Chat (Esc)` return action, **`⌘F` Global Settings Search** across all 6 tabs, live status badges (green active-engine dot, connected connectors count, enabled memories count), and a centered `max-w-2xl` right content canvas.
- **Unified Settings Primitives (`src/components/settings/shared.tsx`)**:
  - Added `SettingsPageHeader`, `SegmentedRow` (eliminating blind cycle buttons), and `ConfirmActionButton` (2-step inline `Del?` confirmation with 2.5s auto-reset).
- **Balanced 6-Tab Information Architecture**:
  - **`GeneralTab.tsx`**: Focused cleanly on Appearance/Language, App Lifecycle (`Auto-Start`, `Menu Bar`, `Idle Auto-Unload`), Mid-Stream `Queue`/`Steer`, and platform-aware `ShortcutsCard` (`⌘` on macOS, `Ctrl+` on Windows/Linux).
  - **`MemoryTab.tsx` (Assistant)**: Unified Agent Presets, Custom System Prompt, Long-Term Memory (standardized Switch size + 2-step delete), Custom `/Skills` (promoted out of hidden collapse), and Local RAG.
  - **`ModelsTab.tsx` (Models & Routing)**: Added a top **Active Route & Auto-Route** card surfacing the active Local/Cloud model, RAM/RSS, Failover pool count, and `Auto-Route` toggle directly beside the `Local | Cloud` sub-tabs.
  - **`PrivacyTab.tsx` (New)**: Dedicated safety & access surface uniting Agent Permission Policy (`Ask | Read-Only | Auto`), `Local Tools`, `PermissionsCard` (macOS), Local AI Gateway (`:11435` OpenAI + `/v1/messages` Anthropic endpoints), and Mobile Companion pairing.
  - **`AdvancedTab.tsx` (Runtime & Engine)**: Elevated On-Demand Runtime Dependencies to the top, switched Inference Backend to an explicit `SegmentedRow`, relocated `macOS GPU Wired Limit`, and added a copyable Engine Log strip.
  - **`ConnectorsTab.tsx`**: Masked plaintext secret inputs (`masked` on MCP Bearer Token and Cloud Search API Key).
- **Verification**:
  - Updated `App.test.tsx`, `locales/en.json`, and `locales/zh-CN.json` (521 matched keys); all checks pass (`verify-quality.mjs`, `nsh check`, `39/39` tests, `nsh build`).
