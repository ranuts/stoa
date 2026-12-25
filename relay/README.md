# Stoa Relay (`stoa-relay.chaxus.com`)

Lightweight, self-hosted Cloudflare Workers + Durable Objects relay (same pattern as `huacnlee/noop` & `yetone/alma`) that bridges **Stoa Mobile** over 5G to your **Stoa Desktop** running at home/office without port forwarding or VPN.

## Protocol
Mirrors Stoa's local LAN gateway (`/stoa/v1/*`) 1-to-1:
- `GET  /health` — Relay health check (`{"ok":true,"service":"stoa-relay"}`)
- `POST /room/<roomId>/stoa/v1/desktop/push` — Desktop pushes state snapshot & drains queued mobile commands
- `GET  /room/<roomId>/stoa/v1/status` — Mobile polls live desktop state
- `POST /room/<roomId>/stoa/v1/prompt` — Mobile sends a prompt for Desktop to execute
- `POST /room/<roomId>/stoa/v1/approval` — Mobile approves/denies a pending Desktop HITL tool call
- `POST /room/<roomId>/stoa/v1/abort` — Mobile stops active Desktop generation

## Deploy (Cloudflare Workers Free Tier)
```bash
cd relay
npx wrangler deploy
```
Custom domain `stoa-relay.chaxus.com` is configured directly in `wrangler.jsonc`.
