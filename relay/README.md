# Stoa Self-Hosted 5G E2EE Relay

Lightweight, zero-idle-cost Cloudflare Workers + Durable Objects relay (WebSocket Hibernation + **AES-256-GCM End-to-End Encryption**, inspired by `huacnlee/noop` & `yetone/alma`) that bridges **Stoa Mobile** over 5G/Wi-Fi to your **Stoa Desktop** running at home or office without port forwarding or VPN.

> **Why Self-Hosted Instead of a Shared Public Relay?**
> 1. **Zero Abuse & Domain-Ban Risk**: Open anonymous relays attract spam/C2 abuse that can trigger Cloudflare Abuse takedowns or runaway bills. Deploying on your own Cloudflare Free Tier account gives you an isolated personal tunnel locked with `RELAY_SECRET`.
> 2. **True End-to-End Encryption (AES-256-GCM)**: Every chat snapshot, HITL approval, command, and remote desktop frame is encrypted on Desktop/Mobile using a 256-bit `e2eeKey` stored only in your OS Keychain. Even your own Relay Worker only ever forwards `{ type: "e2ee", iv, ct }` ciphertext.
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

## 2. Lock It to Yourself Only (Strongly Recommended)

Set an encrypted Worker secret so nobody else can create rooms, claim codes, or consume your quota even if they guess your URL:

```bash
cd relay
bunx wrangler secret put RELAY_SECRET
```

When `RELAY_SECRET` is set, every `/room/*` and `/pair/*` request must include `X-Relay-Secret: <secret>` or `?key=<secret>`, otherwise the Worker immediately rejects it with `403 Forbidden` at the Cloudflare edge before touching any Durable Object.

## 2b. Optional Offline Push Alerts (When Mobile App Is Swiped Away)

While Stoa Mobile is open, it receives instant local notifications over WebSocket. To also receive alerts when your phone is locked or the app was closed, set a push webhook (e.g. **Bark**, **ntfy**, **Gotify**, or **Pushover**):

```bash
cd relay
bunx wrangler secret put PUSH_WEBHOOK_URL
```

## 3. Connect Stoa Desktop & Mobile

1. Open **Stoa Desktop** → **Settings → Network & Sync → 5G Remote Relay (Optional)** → click **Configure**.
2. Paste your private Worker URL including `?key=<your-RELAY_SECRET>`, e.g.:
   ```text
   https://stoa-relay.<your-subdomain>.workers.dev?key=<your-secret>
   ```
   Click **Save** (stored encrypted in your OS Keychain; once saved, restarting Desktop automatically reconnects to the same E2EE room).
3. Turn on **Allow Phone Connection** (`允许手机连接这台电脑`), then click **Copy Pair Link** (or scan the QR code).
4. Open **Stoa Mobile** → **Remote (`远程`) Tab** → tap **Paste from Clipboard & Connect** (or on the same Wi-Fi, simply enter your Desktop's **IP + 6-Digit Pair Code**).

---

## Protocol, E2EE & Free-Tier Efficiency

- **Application-Layer E2EE (`src/e2ee.ts`)**: 256-bit AES-GCM with per-message random 96-bit IV. The Relay Durable Object stores only encrypted state envelopes in RAM and never sees plaintext or decryption keys.
- **WebSocket Hibernation** (`GET /room/<roomId>/stoa/v1/ws?role=desktop|mobile&token=<token>`):
  - Idle connections hibernate at the Cloudflare edge (**0 polling requests**, **0 GB-s billed**).
  - Keepalive `"ping"` → `"pong"` is answered via `setWebSocketAutoResponse` without waking the Durable Object.
  - Real-time peer presence (`peers`) and per-device revocation (`revoke_peer` → close code `4003`).
- **Ephemeral 6-Digit Pairing Directory** (`POST /pair/register` & `POST /pair/claim`): 10-minute RAM-only TTL with per-IP rate limiting (6 attempts/min).
- **Health Check**: `GET /health` → `{"ok":true,"service":"stoa-relay","transport":"ws-hibernation+http","authRequired":true|false}`.
