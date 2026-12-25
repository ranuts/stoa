# 2026-12-25 — Routing UX: Visual Failover Chain, Local Gateway Discovery & 1-Click Agent Helpers

## Highlights

Made Stoa's compliant multi-provider routing and local AI gateway immediately discoverable and usable without manual port guessing or curl command crafting:

1. **Visual Failover Chain with Priority Ordering (`ModelsTab.tsx` + `provider-pool.ts`)**
   - Added a dedicated **Failover Chain** card directly inside **Settings → Models & Routing** when Auto-Failover is enabled.
   - Displays the exact runtime fallback order (`PRIMARY` followed by `#1`, `#2`, ... backup providers) with live `cooldown` badges and `↑` / `↓` buttons to reorder backup priority (`getProviderFailoverOrder()` / `setProviderFailoverOrder()`).
   - Shows a clear hint when only one cloud provider is configured, guiding users to add a second provider to activate automatic fallback.

2. **1-Click Localhost Gateway Auto-Discovery (`provider-pool.ts` + `ModelsTab.tsx`)**
   - Added `detectLocalGateways()` probing standard localhost OpenAI-compatible ports (`Ollama :11434`, `LM Studio :1234`, `LiteLLM :4000`, `Magpie / CLIProxy :8317`, `Local Proxy :8787`, `Open-WebUI :3000`) via `/v1/models` with a 900ms timeout.
   - Added a **Scan Localhost** card inside the **Local Gateway** provider accordion in `ModelsTab.tsx` so users can detect running gateways and click **Connect** to fill Base URL, fetch discovered model IDs, and activate immediately.

3. **1-Click External Agent Connection Helpers (`PrivacyTab.tsx`)**
   - Upgraded the **Local AI Gateway (`:11435`)** card under **Settings → Privacy & Access** with one-click copy helpers:
     - **Copy Claude Code Cmd**: copies `ANTHROPIC_BASE_URL=http://127.0.0.1:11435 ANTHROPIC_AUTH_TOKEN=<token> claude` ready to paste into Terminal.
     - **Copy OpenAI URL**: copies `http://127.0.0.1:11435/v1` for Cursor, Cline, and OpenAI SDK clients.
     - **Copy Token**: copies the full Bearer / `x-api-key` token.
     - **Copy Pair Link**: preserves existing Mobile Companion pairing flow.
   - Added a live monospace command preview directly beneath the action bar.

## Affected Files

- `src/provider-pool.ts` — `DetectedLocalGateway`, `getProviderFailoverOrder`, `setProviderFailoverOrder`, `detectLocalGateways`, and custom-order support in `buildCompliantFailoverCandidates`.
- `src/components/settings/ModelsTab.tsx` — Visual Failover Chain card with `↑` / `↓` priority controls and Local Gateway localhost scanner card.
- `src/components/settings/PrivacyTab.tsx` — 1-click Claude Code / OpenAI URL / Token copy helpers and monospace command preview.
- `locales/en.json`, `locales/zh-CN.json` — Matching English and Simplified Chinese strings for failover hints, local gateway scanning, and agent copy actions.
- `src/provider-pool.test.ts` — Unit test covering custom failover priority ordering and test-state reset.

## Verification

- `node scripts/verify-quality.mjs` — PASS (locale parity, version parity, frontmatter, changelog bidirectional index).
- `nsh check` — PASS (zero TypeScript errors, zero type escapes).
- `nsh test` — PASS (`40/40` tests passing).
- `nsh build` & `bash scripts/package-macos.sh` — PASS (`Stoa.app` packaged and launched).
