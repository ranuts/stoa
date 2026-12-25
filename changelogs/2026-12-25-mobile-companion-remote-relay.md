# 2026-12-25 · Mobile Companion Remote Execution & Cloudflare Worker Relay

## Highlights
- **Desktop Bidirectional Remote Bridge (`src/gateway.ts`, `src/controllers/engine-actions.ts`, `App.tsx`)**:
  - Upgraded the embedded Local AI Gateway (`:11435`) with opt-in LAN binding (`0.0.0.0`), strict Bearer token auth, private LAN Host allowlist, and automatic LAN IPv4 discovery.
  - Kept stdin/stdout NDJSON IPC open so Desktop Stoa pushes live state snapshots (sessions, streaming overlay, active model, pending HITL approvals) and receives mobile commands in real time.
  - Added `/stoa/v1/status`, `/stoa/v1/prompt`, `/stoa/v1/approval`, and `/stoa/v1/abort` endpoints.
- **Mobile Companion Client & Pairing UX (`src/remote-client.ts`, `src/url-handler.ts`, `src/components/settings/ConnectorsTab.tsx`, `src/controllers/lifecycle-controller.ts`, `src/controllers/turn-controller.ts`)**:
  - Added zero-regex `stoa://pair?url=...&token=...` deep-link parsing and Keychain persistence (`remote-desktop-pair`) so Mobile auto-reconnects to Desktop across restarts.
  - Forwarded mobile prompts, HITL approval decisions, and aborts directly to Desktop Stoa for execution while mirroring desktop sessions & streaming output.
  - Added Desktop "Copy Mobile Pair Link" button, Mobile Pairing card in Settings, and floating mobile sidebar drawer overlay with tap-to-dismiss backdrop.
- **Self-Hosted 5G Relay (`relay/`)**:
  - Added zero-dependency Cloudflare Workers + Durable Objects relay (`relay/src/index.ts`, `relay/wrangler.jsonc`, `relay/README.md`) mirroring the exact `/stoa/v1/*` protocol for 5G remote control outside LAN.

## Verification
- `node scripts/verify-quality.mjs`: passed (487 locale keys, version parity, 0 legacy imports, 3 skills, changelog parity)
- `nsh check`: 0 type errors
- `nsh test`: 34/34 passed
- `nsh build`: succeeded
