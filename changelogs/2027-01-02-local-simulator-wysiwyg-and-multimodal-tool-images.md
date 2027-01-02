# 2027-01-02 — Local iOS/Android Simulator WYSIWYG Panel, Native `sim__*` Tools, Maestro MCP Preset & Multimodal Tool Images

## Summary

Added built-in, zero-dependency local iOS Simulator & Android Emulator verification to Stoa Desktop — complete with a live WYSIWYG interactive Simulator tab in the right workspace dock, 9 permission-gated `sim__*` tools, one-click `Maestro` (`maestro mcp`) connector support, and a unified multimodal tool-image pipeline across OpenAI, Anthropic, Gemini, and local vision models.

## Key Changes

- **Universal multimodal tool-image pipeline (`packages/inference/src/tool-media.ts`, `packages/inference/src/client.ts`, `apps/stoa/src/mcp.ts`, `apps/stoa/src/harness/tool-loop.ts`, `apps/stoa/src/harness/turn-batch.ts`, `apps/stoa/src/harness/agent-runner.ts`)**:
  - Extract MCP `type: "image"` blocks in `mcpResultText()` and pass validated image data URLs alongside tool text without persisting megabytes of base64 into `threads/*.jsonl`.
  - Forward recent tool screenshots natively inside Anthropic `tool_result` image blocks and via merged OpenAI-compatible multimodal user turns, capped to the 2 most recent screenshots to prevent context window bloat.
- **Native iOS Simulator & Android Emulator driver (`apps/stoa/src/simulator.ts`)**:
  - Zero-dependency iOS Simulator control via `xcrun simctl` + macOS `Simulator.app` Accessibility & CoreGraphics `CGEvent` (auto-upgrading to `idb` when installed, Unicode/Chinese input via `simctl pbcopy` + Cmd+V, max-960px JPEG screenshots via `sips`).
  - Cross-platform Android Emulator/device control via `adb` (`uiautomator dump`, `input tap/swipe/text/keyevent`, `screencap`) and `emulator -avd`.
  - Exposes 9 atomic tools (`sim__list_devices`, `sim__boot_device`, `sim__launch_app`, `sim__describe_ui`, `sim__screenshot`, `sim__tap`, `sim__swipe`, `sim__type_text`, `sim__press_button`) with semantic label targeting and normalized `0..1` coordinates.
- **Connectors, Maestro MCP preset & HITL security (`apps/stoa/src/connectors.ts`, `apps/stoa/src/connector-registry.ts`, `apps/stoa/src/harness/tools/schema.ts`, `apps/stoa/src/controllers/engine-actions.ts`, `apps/stoa/src/controllers/turn-controller.ts`, `apps/stoa/src/storage.ts`, `apps/stoa/src/store/useAppStore.ts`, `apps/stoa/src/components/settings/*`)**:
  - Registered `Simulator` (`builtin-simulator`) and `Maestro` (`mcp-stdio` launching `maestro mcp`) in Settings → Integrations.
  - Enforced strict permission gating: read-only mode allows only `sim__list_devices`, `sim__describe_ui`, and `sim__screenshot`; mutating actions require HITL approval in `ask` mode.
- **Desktop WYSIWYG Simulator Tab (`apps/stoa/src/components/workspace/SimulatorTab.tsx`, `apps/stoa/src/components/WorkspacePanel.tsx`, `apps/stoa/App.tsx`, `apps/stoa/locales/*.json`)**:
  - Added an interactive `Simulator` / `模拟器` tab to the desktop right workspace dock that auto-opens whenever AI interacts with a simulator, displays live 1.5s frames with click-to-tap, hardware/scroll/theme quick buttons, Unicode typing, and glowing AI/user tap overlays.

## Verification
- Added unit tests in `apps/stoa/src/simulator.test.ts` and `packages/inference/src/inference.spec.ts`.
- Verified live on local macOS Xcode iOS Simulator (`xcrun simctl` boot, screenshot JPEG capture, accessibility tree inspection).
- `bun run verify:all` (12/12 passing under `nsh 0.12.0`).
- Published OTA build #34.
