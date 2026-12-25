# Deep Security, OAuth CSRF/SSRF, Sandbox & Abort-Race Hardening

**Date**: 2026-12-25  
**Scope**: `fix(security)`

## Highlights

1. **OAuth CSRF & SSRF Protection**
   - Added cryptographic `state` validation to OpenRouter OAuth PKCE callback (`src/openrouter-oauth.ts`).
   - Enforced HTTPS-only / loopback-guarded OAuth endpoint validation across MCP OAuth discovery (`src/mcp-oauth.ts`) and MCP HTTP transport (`src/mcp.ts`).

2. **Fine-Grained HITL & OS Sandbox Hardening**
   - Tightened `approvalScopeKey()` (`src/hitl.ts`) to allow session-wide approval only for explicitly safe read-only shell binaries and read-only `git` subcommands (`status`, `diff`, `log`, `branch`, `show`, `rev-parse`); interpreters, `run_applescript`, and `open_app_or_url` always prompt individually.
   - Strengthened `HIGH_RISK_SHELL_RE`, symlink/workspace path containment (`src/tools/sandbox.ts`, `src/tools/executor.ts`), and Seatbelt profile restrictions (`src/tools/os-sandbox.ts`).

3. **Gateway, Cloud Secret Masking & Mobile Keychain**
   - Required CSPRNG (`crypto.getRandomValues`) for Gateway tokens, expanded gateway secret-masking patterns, validated JSON bodies with size limits, and prevented forwarding Stoa's master Authorization header to local upstream (`src/gateway.ts`).
   - Applied `maskSecretsForCloud()` to Anthropic message blocks and propagated upstream streaming error chunks cleanly (`src/client.ts`).
   - Added iOS/Android `Storage` persistence fallback in `src/keychain.ts`.

4. **Abort-Safe Modals & Runtime Stability**
   - Raced HITL modal prompts (`requestToolApproval`, `requestAskUser`, `requestWebSetup`) against `AbortSignal` so stopping a turn never leaves orphaned awaits (`src/controllers/turn-controller.ts`).
   - Hardened CLI/engine/web/voice/storage error handling and timeouts (`src/agent-runner.ts`, `src/engine.ts`, `src/web.ts`, `src/voice.ts`, `src/storage.ts`, `src/rag.ts`, `src/url-handler.ts`).

## Verification

- `node scripts/verify-quality.mjs` — pass
- `nsh check` — pass (0 errors)
- `nsh test` — pass (58/58 tests)
