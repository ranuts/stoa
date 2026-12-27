# Stoa Self-Hosted 5G E2EE Relay

Lightweight, zero-idle-cost Cloudflare Workers + Durable Objects relay (WebSocket Hibernation + **AES-256-GCM End-to-End Encryption**, inspired by `huacnlee/noop` & `yetone/alma`) that connects **Stoa Mobile** over 5G/Wi-Fi to your **Stoa Desktop** running at home or office without port forwarding or VPN.

> **Why Self-Hosted Instead of a Shared Public Relay?**
> 1. **Zero Abuse & Domain-Ban Risk**: Open anonymous relays attract spam/C2 abuse that can trigger Cloudflare Abuse takedowns or runaway bills. Deploying on your own Cloudflare Free Tier account gives you an isolated personal tunnel locked with `RELAY_SECRET`.
> 2. **True End-to-End Encryption (AES-256-GCM)**: Every chat snapshot, HITL approval, command, and remote desktop frame is encrypted on Desktop/Mobile using a 256-bit `e2eeKey` generated on the desktop. The key reaches the phone inside the QR code or pairing link and never passes through the Relay, which only forwards ciphertext. The Relay still sees metadata: which devices are connected, when, message sizes, and whether a message is state, a screen frame or a command.
> 3. **LAN-First Zero-Cloud Default**: On the same Wi-Fi, Stoa works out of the box with zero cloud setup via **IP + 6-Digit Pair Code** (`http://<lan-ip>:11435`). Deploy this Relay whenever you want seamless **5G remote access** away from home.

---

## 1. Deploy Your Private Relay (Cloudflare Workers Free Tier, ~1 Minute)

```bash
cd relay
bunx wrangler login   # one-time Cloudflare sign-in
bunx wrangler deploy
```

Wrangler prints your private Worker URL, e.g. `https://stoa-relay.<your-subdomain>.workers.dev`.
*(Optional: bind a 1-level custom domain such as `stoa-relay.yourdomain.com` in `relay/wrangler.jsonc` or Cloudflare Dashboard so Universal SSL covers it automatically.)*

## 2. Lock It to Yourself (Required)

Set an encrypted Worker secret. Until it is set, the Relay answers every request except `/health` with `503`:

```bash
cd relay
bunx wrangler secret put RELAY_SECRET
```

Stoa sends the secret in a header (`X-Relay-Secret`, or a WebSocket subprotocol), never in the request URL. Anything else gets `403 Forbidden` before touching a Durable Object.

## 2b. Optional Offline Push Alerts (When Mobile App Is Swiped Away)

While Stoa Mobile is open, it receives instant local notifications over WebSocket. To also get a generic "needs your approval" or "reply ready" alert (no content: the Relay cannot read it) when your phone is locked or the app was closed, set a push webhook (e.g. **Bark**, **ntfy**, **Gotify**, or **Pushover**):

```bash
cd relay
bunx wrangler secret put PUSH_WEBHOOK_URL
```

## 3. Connect Stoa Desktop & Mobile

1. Open **Stoa Desktop** → **Settings → Phone & API → Reach this computer away from home** → click **Configure**.
2. Paste your private Worker URL including `?key=<your-RELAY_SECRET>`, e.g.:
   ```text
   https://stoa-relay.<your-subdomain>.workers.dev?key=<your-secret>
   ```
   Click **Save** (stored encrypted in your OS Keychain; once saved, restarting Desktop automatically reconnects to the same E2EE room).
3. Turn on **Allow Phone Connection** (`允许手机连接这台电脑`), then click **Copy Pair Link** (or scan the QR code).
4. Open **Stoa Mobile** → **Remote (`远程`) Tab** → tap **Paste from Clipboard & Connect** or scan the QR code with the phone camera. The 6-digit code works on the same Wi-Fi only.

> **Upgrading:** the protocol changed (v2). Redeploy the Relay, update Desktop and Mobile together, then pair again.

---

## Protocol, E2EE & Free-Tier Efficiency

- **Application-Layer E2EE (`src/e2ee.ts`)**: 256-bit AES-GCM with per-message random 96-bit IV; the message kind is authenticated, and the desktop accepts each command once, within 3 minutes. The Relay Durable Object stores only encrypted state envelopes in RAM and never sees plaintext or decryption keys.
- **WebSocket Hibernation** (`GET /room/<roomId>/stoa/v1/ws?role=desktop|mobile`, credentials in `Sec-WebSocket-Protocol`):
  - Idle connections hibernate at the Cloudflare edge (**0 polling requests**, **0 GB-s billed**).
  - Keepalive `"ping"` → `"pong"` is answered via `setWebSocketAutoResponse` without waking the Durable Object.
  - Real-time peer presence (`peers`) and disconnecting a phone (`revoke_peer` → close code `4003`). The desktop then renews token, key and room, so the removed phone cannot come back; other phones pair again.
- **Health Check**: `GET /health` → `{"ok":true,"service":"stoa-relay","transport":"ws-hibernation+http","authRequired":true,"configured":true|false}`.
