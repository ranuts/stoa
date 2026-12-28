# Live CLI Model Discovery, Thinking Effort Controls, and Custom Composer Popover

**Date**: 2026-12-28

## Highlights

- **Live CLI Model Discovery (`apps/stoa/src/cli-backend.ts`, `packages/inference/src/cloud-presets.ts`)**:
  - Queried `gemini models -o json` (with fallback to `gemini --list-models`) during Gemini CLI probing and parsed the CLI's live authorized model catalog via `parseGeminiModelsOutput()` instead of polluting the picker with hardcoded nonexistent model IDs.
  - Preferred live `~/.codex/models_cache.json` entries over static defaults when present for Codex CLI.
  - Added official `Google Gemini` API provider preset (`https://generativelanguage.googleapis.com/v1beta/openai`) alongside existing cloud providers so API-key users can fetch live Gemini models via `/models`.
- **Thinking Effort End-to-End (`packages/core`, `packages/inference`, `apps/stoa`)**:
  - Extended `ReasoningEffort` to `"none" | "low" | "medium" | "high" | "xhigh"` and persisted `reasoningEffort` in `useAppStore` and `storage.ts` (auto-migrating legacy `enableThinking` configs).
  - Forwarded thinking effort across all backends:
    - Claude CLI (`--effort <level>`) and Codex CLI (`-c model_reasoning_effort=<level>`).
    - Anthropic Messages API (`output_config: { effort }` with automatic `declinedParams` fallback and `thinking` omission when `"none"`).
    - OpenAI-compatible Cloud APIs & OpenRouter (`reasoning_effort`) and local engines (`enable_thinking` + `reasoning_effort` clamped to `high`).
- **Custom Stoa Composer Select Popover (`TaskControls.tsx`, `ComposerPopovers.tsx`)**:
  - Replaced the native OS `Menu.popup` dropdown on the desktop Composer controls pill with a custom Stoa popover matching the model switcher card aesthetic.
  - Exposed inline 1-click segmented controls for **Thinking Effort** (`Off` / `Low` / `Med` / `High` / `Max`) and **Permission Mode** (`Ask` / `Auto` / `Read`) — eliminating cascading OS submenus — plus Auto-route, Choose model, and Web search toggles on both desktop and mobile.

## Verification

- `bun scripts/verify-quality.ts`
- `bun run typecheck:packages` & `bun run typecheck:apps`
- `bun run test:packages`, `bun run test:relay`, `(cd apps/site && bun run test && bun run build)`
- `bun run eval:harness`, `bun run test:e2e`
- `bun run check`, `bun run test`, `bun run build`
