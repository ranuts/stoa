# `stoa-gateway` (`apps/gateway`)

Embedded localhost API & Mobile Companion gateway bundled into `apps/stoa/src/gateway-script.ts` and spawned as a child process by the desktop Stoa app (via `spawnJsRuntime()` preferring Bun, with Node.js fallback).

## What It Provides

- **OpenAI & Anthropic Messages API translation** (`/v1/models`, `/v1/chat/completions`, `/v1/messages`) with streaming SSE, tool calls, cancellation, failover, and outbound secret masking.
- **Local MCP memory server** for exposing Stoa workspace memories to local tools.
- **Mobile Companion bridge**: encrypted end-to-end command & state sync over LAN or `apps/relay` (5G Relay), 6-digit one-time PIN pairing with rate limiting, macOS Screen Sharing RFB 3.8 lock-screen viewing/unlocking (root port-5900 owner verification, Apple DH validation, static-frame zero-copy skipping), read-only safety gates, and peer revocation.

## Security Invariants (Mandatory)

- **Zero wildcard CORS (`*`)**; validates `Host` headers and rejects cross-origin browser `Origin` requests with HTTP `403`.
- **Secrets passed strictly via `stdin`** — never via CLI arguments or environment dumps.
- **Clean lifecycle**: shuts down immediately on `stdin` EOF with zero orphan child processes; large bundles (>64 KiB) execute via content-hashed `.mjs` files to avoid Linux `MAX_ARG_STRLEN` (`E2BIG`) and Windows command-line limits.
- **Privilege isolation**: API tokens cannot access phone companion endpoints, and paired phones cannot remotely switch permission mode to `auto`.

## Build & Verify

Whenever you modify any file under `apps/gateway/src/`, regenerate the embedded script and run the E2E suite:

```bash
# Type-check gateway sources
(cd apps/gateway && bun run typecheck)

# Regenerate apps/stoa/src/gateway-script.ts
bun apps/gateway/build.ts

# Run real localhost E2E integration tests under Bun (and optionally Node)
bun run test:e2e
bun scripts/test-gateway-e2e.ts node
```
