# WebSocket Hibernation Relay, Edge `RELAY_SECRET` Auth & Android CI Release

## Highlights
- **Zero-Idle-Cost WebSocket Hibernation (`relay/src/index.ts`)**:
  - Upgraded `StoaRoom` Durable Object from 1.5s HTTP polling to Cloudflare Durable Objects **WebSocket Hibernation** (`ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose`, and `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))`) so idle connections consume 0 polling requests and 0 GB-s while delivering real-time desktop state & mobile commands.
  - Added optional edge-level `RELAY_SECRET` (`wrangler secret put RELAY_SECRET`) checked via constant-time `safeEqual` on `X-Relay-Secret` / `?key=` before routing to any Durable Object, returning `403 Forbidden` to unauthorized callers.
- **No Hardcoded Public Relay (Secure BYO Relay by Default)**:
  - Removed hardcoded personal relay domain from `src/gateway.ts` (`DEFAULT_RELAY_ORIGIN = ""`) and `relay/wrangler.jsonc` (`workers_dev: true`). Stoa defaults to LAN direct Wi-Fi (`http://<lanIp>:11435`) and enables 5G WebSocket Hibernation relay when the user supplies their own `STOA_RELAY_URL` (supporting `?key=<secret>`).
  - Updated `src/remote-client.ts` and `src/controllers/lifecycle-controller.ts` to connect over WebSocket (`wss://.../stoa/v1/ws?role=mobile`) for relay rooms while keeping HTTP fallback for LAN.
  - Documented 10-second free-tier self-hosting and `RELAY_SECRET` setup in `relay/README.md`.
- **Automated Android APK in GitHub Actions (`.github/workflows/build-all.yml`)**:
  - Added `package-android` job (`ubuntu-24.04`, `nsh package --target android`) and included `*.apk` in the `release` job so tagged releases publish `Stoa-android.apk` alongside macOS, Windows, and Linux bundles.

## Affected Files
- `relay/src/index.ts`
- `relay/wrangler.jsonc`
- `relay/README.md`
- `src/gateway.ts`
- `src/remote-client.ts`
- `src/controllers/lifecycle-controller.ts`
- `.github/workflows/build-all.yml`

## Verification
- Live Cloudflare Worker deploy + `RELAY_SECRET` verification: `/health` (`transport: "ws-hibernation+http"`, `authRequired: true`), unauthorized `/room/*` -> `HTTP 403`, edge `ping` -> `pong`, and bidirectional Desktop <-> Mobile WebSocket state/prompt E2E passed.
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 39/39 passed
