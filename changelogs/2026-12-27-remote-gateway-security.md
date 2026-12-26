# Remote and Gateway Security

## Highlights

- **Pairing secrets no longer pass through the relay**: it held token and encryption key behind a 6-digit code. Away from home, pair by QR code or link; the code still works on the same Wi-Fi.
- **Phone commands are always encrypted, on LAN too**, accepted once, and dropped after 3 minutes. The relay stores and forwards ciphertext only, and refuses to run without `RELAY_SECRET`.
- **An approval answers one specific request**: a late tap on the phone can no longer approve the next tool call. A phone cannot switch the desktop to Auto mode.
- **Removing a phone keeps it out**: token, key and room are renewed, so other phones pair again.
- **The gateway listens on this computer only** unless "Allow Phone Connection" is on. Existing users with a running gateway keep phone access.
- **Closing a client cancels its upstream request.** `/v1/messages` gains images, token usage, the `max_tokens` stop reason, failover and mid-stream errors.
- **Relay alerts for a closed phone app work again**, without content.
- **Desktop state for phones is built when sent**, not on every token.

Relay, desktop and phone must be updated together, then paired again.

## Verification

- `bun run test:e2e` drives the real gateway: cancellation, failover, encryption, replay, approval ids, revocation.
- `relay/index.test.ts` and `src/remote-client.test.ts` cover the relay rules and envelopes. Gateway, relay and a phone client were also run together locally; the relay was not deployed.
