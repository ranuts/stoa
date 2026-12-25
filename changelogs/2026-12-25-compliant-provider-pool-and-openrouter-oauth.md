# 2026-12-25 · Compliant Multi-Provider Failover Pool, OpenRouter OAuth PKCE & Anthropic Gateway Translation

## Architecture & Compliance Decision (Industry Analysis)

Before implementation, we evaluated the 5 mainstream LLM access/subscription patterns — **Local Self-Hosted** (`llama.cpp`/`MLX`), **Official Pay-as-you-go API (BYOK)**, **Official Aggregators** (OpenRouter / Vercel AI Gateway), **Official Flat-Rate Coding Plans** (GLM Coding Plan / Kimi Code), and **Consumer Subscription Pooling Proxies** (such as `yetone/magpie` / CLIProxyAPI):

- **What we adopted from `yetone/magpie`**:
  1. **Multi-Provider Pooling & Automatic Failover**: Automatic failover across user-configured providers on HTTP `429` / `5xx` / quota exhaustion with per-provider cooldowns and daily request/token observability.
  2. **Bidirectional Protocol Translation in Local Gateway**: Exposing `/v1/messages` (Anthropic Messages API) alongside `/v1/chat/completions` so Claude Code, Cursor, Zed, and Codex can share Stoa's local/cloud routing.
  3. **First-Class Official Coding Plans & Open Local Gateway Bridge**: One-click presets for official Coding Plans plus an open `Local Gateway (Ollama / LiteLLM / Magpie)` bridge so advanced users can connect any self-hosted gateway.
- **Compliance Red Lines we intentionally avoided**:
  - **No consumer-subscription OAuth scraping/proxying**: Stoa does **not** bundle reverse-engineered OAuth token extraction, cookie hijacking, or spoofed client headers for consumer plans (Claude Pro/Max, ChatGPT Plus/Pro), which violate vendor Consumer ToS and expose users to account bans.
  - Instead, Stoa delivers a zero-copy-paste sign-in experience via **OpenRouter's official OAuth PKCE flow** (`https://openrouter.ai/auth` → `/api/v1/auth/keys`), keeping Stoa 100% ToS-compliant while keeping the open Local Gateway bridge available for user-managed external gateways.

## Highlights

- **Official OpenRouter OAuth PKCE (`src/openrouter-oauth.ts`, `src/components/settings/ModelsTab.tsx`)**:
  - Added compliant desktop OAuth PKCE (`S256`) browser sign-in with an inline ephemeral `127.0.0.1` callback server that automatically exchanges the code for the user's API key, saves it to the OS Keychain, and fetches available models.
- **Expanded Compliant Provider Presets (`src/cloud-presets.ts`)**:
  - Added first-class presets for `OpenRouter (300+ Models)`, `GLM Coding Plan (Zhipu)`, `Kimi Code (Moonshot)`, and `Local Gateway (Ollama / LiteLLM / Magpie)` with `allowEmptyKey` support for local bridges.
- **Compliant Multi-Provider Failover & Health Tracker (`src/provider-pool.ts`, `src/agent-runner.ts`, `src/controllers/turn-controller.ts`)**:
  - Added `buildCompliantFailoverCandidates`, `isFailoverEligibleError`, `recordProviderSuccess`, and `recordProviderFailure` (60s cooldown on `429`, 5m on quota exhaustion, 30s on `5xx`/network errors, daily request/token counters).
  - Integrated automatic failover directly into `agent-runner.ts` so pre-stream cloud `429`/`5xx`/quota failures seamlessly switch to the next configured compliant provider with a clear notice.
  - Surfaced active Failover Pool status and per-provider daily usage / cooldown badges in `ModelsTab.tsx` (with full `en.json` and `zh-CN.json` parity).
- **Anthropic `/v1/messages` Protocol Translation in Local Gateway (`src/gateway.ts`)**:
  - Extended `EMBEDDED_GATEWAY_SCRIPT` to accept `x-api-key` auth and handle `POST /v1/messages` (direct passthrough when upstream is Anthropic; full streaming + non-streaming OpenAI ↔ Anthropic translation including `tool_use` / `tool_result` for local `llama-server` and OpenAI-compatible cloud providers).
- **Verification (`src/provider-pool.test.ts`)**:
  - Added 5 unit test suites covering preset detection, failover eligibility, cooldown ordering, usage tracking, and `/v1/messages` gateway translation (`39/39` tests passing, `verify-quality.mjs`, `nsh check`, and `nsh build` clean).
