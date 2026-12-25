# Self-Hosted E2EE 5G Relay (`AES-256-GCM`), Persisted Room Secrets & Documentation

## Highlights

- **Application-Layer AES-256-GCM E2EE (`src/e2ee.ts`, `src/gateway-script.ts`, `src/remote-client.ts`, `relay/src/index.ts`)**:
  - Desktop generates and persists a 256-bit `e2eeKey` (`gateway-e2ee-key`), `companionToken`, and `relayRoomId` in OS Keychain so paired phones reconnect seamlessly across Desktop restarts and Wi-Fi/5G switches.
  - All `state`, `screen_frame`, and mobile `command` (`prompt`, `approval`, `abort`, `screen_control`, `screen_input`) payloads travel as `{ type: "e2ee", iv, ct }` ciphertext envelopes; the Relay Durable Object blindly forwards ciphertext without ever seeing plaintext.
- **Security-First Self-Hosted Relay Architecture (Route A — Noop/Alma Pattern)**:
  - Kept `DEFAULT_RELAY_ORIGIN = ""` in `src/gateway.ts` and `relay/wrangler.jsonc` clean of personal domains so the open-source app never exposes a shared anonymous public relay to abuse/billing risks.
  - Added ephemeral 10-minute RAM-only `POST /pair/register` and rate-limited `POST /pair/claim` routes to `relay/src/index.ts` for private Relay deployments.
  - Documented the full self-hosted E2EE Relay rationale, 1-minute Cloudflare Free Tier deployment, `RELAY_SECRET` lock-down, and LAN 6-digit PIN vs 5G E2EE pairing in `relay/README.md`.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `bun scripts/test-gateway-e2e.ts`: live Gateway E2E passes
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
