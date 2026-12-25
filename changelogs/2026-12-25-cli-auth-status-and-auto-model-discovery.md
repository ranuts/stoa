# Official CLI Real Auth Status Badges & Automatic Local Model Discovery

**Date**: 2026-12-25  
**Scope**: `feat(cli)` / `ux(settings)`

## Highlights

1. **Explicit 3-State CLI Readiness (`Logged in · Ready` / `Login needed` / `Not installed`)**
   - Extended `detectInstalledCliAgents()` (`src/cli-backend.ts`) to probe real login readiness and non-secret account labels without ever reading OAuth tokens:
     - **Claude Code CLI**: runs `claude auth status` JSON (`loggedIn`, `subscriptionType`, `email`).
     - **OpenAI Codex CLI**: runs `codex login status` (`Not logged in` vs `Logged in using ChatGPT`).
     - **Google Gemini CLI**: checks `~/.gemini/google_accounts.json` (`active` email), `~/.gemini/settings.json` (`selectedType`), and `oauth_creds.json` existence/size only (zero token reads).
   - Upgraded `CliBackendsCard.tsx` with color-coded status dots & badges (`已登录 · 可用` emerald, `未登录` amber, `未安装` muted) and clear account/version/model-count subtitles.

2. **Zero-Typing Local Model Discovery**
   - Automatically discovers locally configured/cached models (`~/.claude/settings.json`, `~/.codex/models_cache.json` + `~/.codex/config.toml`, `~/.gemini/settings.json`) merged with official CLI model sets and auto-syncs them into Stoa's provider model pills on scan and connect.
   - Added a 1-click **Sync CLI** (`同步状态与模型`) button in `ModelsTab.tsx` and hid the manual model ID input box for CLI agents so users simply click discovered model pills.

## Verification

- `bun scripts/verify-quality.ts` — pass
- `nsh check` & `nsh test` — pass (69/69 tests)
- `nsh build` & `bash scripts/package-macos.sh` — pass
