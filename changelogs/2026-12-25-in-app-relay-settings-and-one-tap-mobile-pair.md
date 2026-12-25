# In-App 5G Relay Settings & 1-Tap Mobile Clipboard Pairing

## Highlights
- **Zero-Terminal Desktop 5G Relay Configuration**:
  - Added encrypted OS Keychain persistence (`loadSavedCustomRelayUrl` / `saveCustomRelayUrl`) in `src/remote-client.ts`, hydrated on desktop launch in `src/controllers/lifecycle-controller.ts`, and wired into `startLocalGateway` + `handleSaveCustomRelayUrl` in `src/controllers/engine-actions.ts`.
  - Added a clean progressive-disclosure **5G Remote Relay (Optional)** row inside `src/components/settings/PrivacyTab.tsx`: stays collapsed as *Off · Same Wi-Fi (LAN)* for zero-setup users; expanding lets owners paste their self-hosted `https://your-relay.workers.dev?key=...` URL, save encrypted to Keychain, and auto-reconnect the running Gateway immediately.
  - Switched `PrivacyTab.tsx` to use `getMobilePairingLink()` so **Copy Pair Link** automatically emits either the 5G Relay link (carrying `?key=` + `token`) or the LAN Wi-Fi link, and added `formatDisplayRemoteHost()` so `?key=` secrets are never displayed in plaintext.
  - Added zero-permission macOS idle/AC sleep prevention (`caffeinate -i -s -w <pid>`) in `src/gateway.ts` while Local AI Gateway / Mobile Bridge is running so the display can still sleep while CPU + Wi-Fi stay alive for remote mobile prompts (auto-releases immediately when Gateway stops).
- **1-Tap Mobile Pairing**:
  - Added a prominent **Paste from Clipboard & Connect** primary button in mobile `PrivacyTab.tsx` that reads `Clipboard.readText()` and pairs in a single tap, alongside the manual `stoa://pair?...` input fallback.
  - Updated `relay/README.md` with the zero-terminal Settings setup flow and added matching `en` / `zh-CN` locale keys.

## Affected Files
- `src/remote-client.ts`
- `src/store/useAppStore.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/controllers/engine-actions.ts`
- `src/components/settings/shared.tsx`
- `src/components/settings/PrivacyTab.tsx`
- `App.tsx`
- `locales/en.json`
- `locales/zh-CN.json`
- `relay/README.md`

## Verification
- `node scripts/verify-quality.mjs` -> passed (556 locale keys matched)
- `nsh check` -> 0 type errors
- `nsh test` -> 45/45 passed
