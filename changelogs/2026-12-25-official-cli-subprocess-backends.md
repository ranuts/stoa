# 2026-12-25 — Official CLI Subprocess Backends (Route B: Claude Code, Codex & Gemini CLI)

## Compliance & Architecture Analysis: Route A vs Route B

When users want to leverage existing consumer subscriptions (Claude Pro/Max, ChatGPT Plus/Pro, Google Gemini) inside a desktop AI workbench, the ecosystem has split into two fundamentally different technical approaches with vastly different compliance and account-ban risk profiles:

| Dimension | Route A: Consumer OAuth Token Extraction / Reverse Proxy (e.g. Magpie, CLIProxyAPI) | Route B: Official CLI Subprocess Invocation (Adopted by Stoa, Zed ACP, JetBrains) |
| --- | --- | --- |
| **Mechanism** | Extracts or replays first-party OAuth `access_token`/`refresh_token` and sends spoofed HTTP requests to private vendor endpoints. | Spawns the user's locally installed official CLI binary (`claude`, `codex`, `gemini`) as a child process using its native headless streaming mode (`stream-json` / `--json`). |
| **Credential Access** | Reads `~/.claude/`, `~/.codex/`, Keychain, or runs third-party OAuth client impersonation. | **Zero token access.** Stoa never reads, stores, or forwards any OAuth token or credential file. |
| **Vendor ToS & Ban Risk** | **High** — Anthropic, OpenAI, and Google actively prohibit third-party harnesses from replaying consumer OAuth tokens; accounts and OAuth clients are regularly blocked or banned. | **Low / Aligned with Official SDKs** — All network requests, version checks, auth refresh, and policy enforcement are executed by the vendor's own unmodified CLI binary. |
| **Stoa Policy** | Never built into Stoa core (users who self-host Magpie can optionally connect it via `Local Gateway`). | **Built into Stoa as first-class `cli://` backends** (`cli://claude`, `cli://codex`, `cli://gemini`). |

## Highlights

1. **Official CLI Subprocess Engine (`src/cli-backend.ts`)**
   - Added first-class support for three official subscription CLIs:
     - **Claude Code CLI** (`cli://claude`): spawns `claude -p --output-format stream-json --verbose --include-partial-messages --no-session-persistence`, mapping Stoa `permissionMode` (`readonly -> plan`, `ask -> default`, `auto -> acceptEdits`) and binding `--add-dir <workspaceDir>`.
     - **OpenAI Codex CLI** (`cli://codex`): spawns `codex exec --json --ephemeral --skip-git-repo-check`, mapping `readonly -> -s read-only`, `ask/auto -> -s workspace-write`, binding `-C <workspaceDir>`, and piping prompts via `stdin` (`-`) to avoid `ARG_MAX` limits.
     - **Google Gemini CLI** (`cli://gemini`): spawns `gemini --output-format stream-json` with `stdin` prompt delivery.
   - Zero shell interpolation: spawns via `/usr/bin/env` with explicit argv arrays and merged Homebrew/nvm/local `PATH`.
   - Real-time NDJSON stream parsers (`parseClaudeStreamLine`, `parseCodexStreamLine`, `parseGeminiStreamLine`) emit live content deltas, reasoning deltas, and token usage metrics into Stoa's `StreamPacer` and `StreamingOverlay`.
   - Full `AbortSignal` cancellation (`child.kill()`) and multi-turn conversation transcript formatting (`buildCliConversationPrompt`).
   - Added `detectInstalledCliAgents()` to probe installed binaries and `--version` without touching credential stores.

2. **Seamless Routing & Auto-Failover Integration (`cloud-presets.ts`, `provider-pool.ts`, `agent-runner.ts`)**
   - Registered `claude-cli`, `codex-cli`, and `gemini-cli` presets (`category: "cli-agent"`, `allowEmptyKey: true`) in `CLOUD_PROVIDERS`.
   - Extended `isFailoverEligibleError()` to recognize subscription rolling usage limits (`usage limit`, `limit reached`, `hit your limit`), enabling automatic fallback from e.g. `Claude Code CLI` → `OpenAI Codex CLI` → `OpenRouter` / `GLM Coding Plan`.
   - Updated `Composer.tsx` status indicator so `cli://` and `Local Gateway` routes display green ready status without requiring an API key.

3. **1-Click CLI Detection & Activation UI (`ModelsTab.tsx`, `locales/*.json`)**
   - Added the **Official Subscription CLIs (Compliant Subprocess)** card at the top of **Settings → Models & Routing → Cloud** with a **Detect CLIs** scanner showing installed version, login/install command copy buttons, and 1-click **Connect** activation.
   - Tailored accordion rows for `cli-agent` presets to hide irrelevant API Key / Base URL fields and show a clean CLI session notice with direct model pills (`sonnet`, `opus`, `haiku`, `gpt-5.4`, `gpt-5.3-codex`, `o3`, `gemini-2.5-pro`, `gemini-2.5-flash`).

## Affected Files

- `src/cli-backend.ts` — Official CLI binary discovery, safe argv/stdin builder, NDJSON stream parsers, and `streamCliBackend()`.
- `src/cli-backend.test.ts` — Unit tests for `cli://` URL routing, prompt formatting, argv/sandbox flags, stream parsers, and CLI failover.
- `src/cloud-presets.ts` — `cli-agent` category and `claude-cli` / `codex-cli` / `gemini-cli` presets.
- `src/provider-pool.ts` — Subscription usage-limit failover error matching.
- `src/agent-runner.ts` — Dispatch `cli://` active routes to `streamCliBackend()`.
- `src/components/settings/ModelsTab.tsx` — Official Subscription CLIs detection & 1-click connect card + streamlined CLI preset accordion.
- `src/components/Composer.tsx` — Green status indicator support for `cli://` and localhost routes.
- `locales/en.json`, `locales/zh-CN.json` — Matching English and Simplified Chinese strings for CLI backends.

## Verification

- `node scripts/verify-quality.mjs` — PASS (locale parity, version parity, frontmatter, changelog bidirectional index).
- `nsh check` — PASS (zero TypeScript errors, zero type escapes).
- `nsh test` — PASS (`45/45` tests passing).
- `nsh build` & `bash scripts/package-macos.sh` — PASS (`Stoa.app` packaged and launched).
