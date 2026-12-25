# Stoa Self-Hosted 5G Relay

Lightweight, zero-idle-cost Cloudflare Workers + Durable Objects relay (WebSocket Hibernation, inspired by `huacnlee/noop` & `yetone/alma`) that bridges **Stoa Mobile** over 5G to your **Stoa Desktop** running at home/office without port forwarding or VPN.

> **Security by default**: Stoa does **not** hardcode any public shared relay. On the same Wi-Fi, Stoa pairs directly over LAN (`http://<lan-ip>:11435`) with zero cloud traffic. For 5G / remote access, deploy your own private relay in 10 seconds on Cloudflare Workers Free Tier below.

## 1. Deploy Your Own Private Relay (Free Tier)

```bash
cd relay
bunx wrangler deploy
```

Wrangler prints your private Worker URL, e.g. `https://stoa-relay.<your-subdomain>.workers.dev` (or bind your own custom domain in Cloudflare Dashboard).

## 2. Lock It to Yourself Only (Recommended)

Set an encrypted Worker secret so nobody else can create rooms or consume your free quota even if they guess your URL:

```bash
cd relay
bunx wrangler secret put RELAY_SECRET
```

When `RELAY_SECRET` is set, every `/room/*` request must include `X-Relay-Secret: <secret>` or `?key=<secret>`, otherwise the Worker immediately returns `403 Forbidden` at the edge before touching any Durable Object.

## 2b. Optional Offline Mobile Push Alerts (When App Is Killed)

While Stoa Mobile is running, it receives instant local notifications over WebSocket. To also receive alerts when your phone is locked or the app was swiped away, set any push webhook (e.g. **Bark**, **ntfy**, **Gotify**, **Pushover**, or your own APNs/FCM gateway):

```bash
cd relay
bunx wrangler secret put PUSH_WEBHOOK_URL
```

Whenever Desktop finishes a reply or requests an HITL tool approval and no mobile WebSocket is connected, `stoa-relay` posts `{ title, body, source: "stoa-relay", ts }` to your webhook.

## 3. Connect Stoa Desktop & Mobile (Zero Terminal Needed)

1. Open Stoa Desktop → **Settings → Privacy & Access → 5G Remote Relay (Optional)** → click **Configure**.
2. Paste your private Worker URL (including `?key=<secret>` if `RELAY_SECRET` is set) and click **Save** (stored encrypted in your OS Keychain).
3. Click **Start** on **Local AI Gateway**, then click **Copy Pair Link**.
4. Open Stoa on your iPhone/Android → **Settings → Privacy & Access** → tap **Paste from Clipboard & Connect**.

## Protocol & Free Tier Efficiency
- **WebSocket Hibernation** (`GET /room/<roomId>/stoa/v1/ws?role=desktop|mobile&token=<token>`):
  - Idle connections hibernate at the Cloudflare edge (**0 polling requests**, **0 GB-s billed**).
  - Keepalive `"ping"` -> `"pong"` is handled via `setWebSocketAutoResponse` without waking the Durable Object.
  - Real-time prompt / streaming / HITL approval push with millisecond latency.
- **HTTP Fallback** (`/room/<roomId>/stoa/v1/*`): mirrors Stoa's local LAN gateway 1-to-1 (`desktop/push`, `status`, `prompt`, `approval`, `abort`).
- **Health Check**: `GET /health` -> `{"ok":true,"service":"stoa-relay","transport":"ws-hibernation+http","authRequired":true|false}`.
