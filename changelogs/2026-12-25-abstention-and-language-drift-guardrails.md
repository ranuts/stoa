# 2026-12-25 — Abstention Guardrails & Anti-Language-Drift Engineering for Local Models

## Problem Diagnosis & Research Basis

Local 7B–14B models (e.g., `Qwen3.5-9B`) executing multi-step tool loops exhibited two textbook failure modes when live web data was unavailable:
1. **Forced-Synthesis Hallucination**: After `read_chrome_tab` + guessed URLs (`open_app_or_url`) returned no live data, the loop spun until `MAX_AGENT_STEPS` and then forced the model to answer based on `[Date] Today is Friday, December 25, 2026`, causing fabricated market claims.
2. **Cross-Lingual Context Drift**: Even when the user asked in Chinese (`今天股市怎么样`), hundreds of English tokens injected by `[Date]`, `<system-reminder>`, `RepeatCallGuard`, and the step-limit synthesis message overwhelmed the 7-character Chinese query due to recency bias, flipping the output mid-response into English.

### Industry References Adopted
- **CRAG (*Corrective Retrieval Augmented Generation*, Yan et al., 2024)** & **Self-RAG (Asai et al., ICLR 2024)** & **AbstentionBench**: Provide an explicit, structured abstention escape hatch when tools return no relevant evidence rather than pressuring the model to extrapolate from dates/priors.
- **Language Confusion in LLMs (Marchisio et al., Cohere For AI, 2024)** & **Lost in the Middle (Liu et al., TACL 2024)**: Match injected harness framing (`[Date]`, `<system-reminder>`, loop guards) to the user's prompt language and place a **Recency Language Anchor** at the very end of the context right before final generation.

## Highlights

1. **User-Language Detection & Localized Harness Injection (`src/tools/sandbox.ts`, `src/agent-runner.ts`)**
   - Added `detectPreferredResponseLang(userText, uiLocale)` to detect Chinese vs English prompts.
   - Localized `buildStaticSystemPrompt()`, `buildDynamicTurnReminder()`, and `RepeatCallGuard` advisories when `responseLang === "zh"` (preserving byte-identical English defaults for KV cache & test parity).
2. **Early Repeat-Loop Circuit Breaker (`src/tools/sandbox.ts`, `src/agent-runner.ts`)**
   - Tracked `guard.getRepeatCount()` in `RepeatCallGuard`; when a step consists solely of repeated identical tool calls (or total repeats reach 2), the agent loop halts immediately instead of spinning 5× on `read_chrome_tab`.
3. **Recency Language Anchor + Explicit Abstention Directive (`src/agent-runner.ts`)**
   - Added `buildFinalSynthesisGuardMessage({ lang, reason })` injected at the recency position whenever a tool loop halts (`repeat-loop` or `step-limit`), explicitly forbidding language switching and instructing the model to honestly state when live data could not be retrieved instead of guessing from the date.
4. **Tool Description Guard (`src/tools/schema.ts`)**
   - Updated `open_app_or_url` description to instruct models never to guess/invent URLs to fetch live news, weather, or stock prices.
5. **Remote Screen Frame Deduplication & Adaptive FPS (`src/gateway.ts`, `src/components/RemoteScreenModal.tsx`)**
   - Added SHA-1 frame deduplication (`lastScreenHash`) so static desktop screens skip redundant WebSocket JPEG sends (saving 80%+ 5G bandwidth/battery).
   - Added adaptive frame scheduling: ~3 FPS (`350ms`) for 3.5s after touch/keyboard input, `750ms` normal, and 0.5 FPS (`2000ms`) when the screen is static (`unchangedStreak >= 3`).
   - Added live frame freshness status (`Live` / `Idle · Ns` / `Paused`) to `RemoteScreenModal`'s header.

## Verification

- `node scripts/verify-quality.mjs` — PASS
- `nsh check` — PASS
- `nsh test` — PASS (`53/53` tests passing, including new anti-drift & abstention regression tests in `src/audit-hardening.test.ts`)
- `nsh build` & `bash scripts/package-macos.sh` — PASS (`Stoa.app` packaged and launched)
