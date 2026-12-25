# Mobile UX Polish & Live Cloudflare Relay Bridge (`stoa-relay.chaxus.com`)

## Highlights
- **Live Cloudflare Workers + Durable Objects Relay (`https://stoa-relay.chaxus.com`)**:
  - Bound custom domain `stoa-relay.chaxus.com` in `relay/wrangler.jsonc` (`workers_dev: false`, Durable Object `STOA_ROOM` -> `StoaRoom`) and deployed live (`GET /health` returns `{"ok":true,"service":"stoa-relay"}`).
  - Wired `src/gateway.ts` (`EMBEDDED_GATEWAY_SCRIPT`) to maintain a 1.5s heartbeat loop pushing `latestDesktopState` to `POST https://stoa-relay.chaxus.com/room/<roomId>/stoa/v1/desktop/push` and draining queued mobile `prompt`, `approval`, and `abort` commands into Desktop's NDJSON IPC.
  - Updated `getMobilePairingLink()` to emit `stoa://pair?url=https://stoa-relay.chaxus.com/room/<roomId>&token=<token>` so Mobile Companion works seamlessly across both 5G cellular and LAN Wi-Fi, with automatic LAN fallback.
- **Responsive Mobile Settings, Keyboard Avoidance & Compact Composer Toolbar**:
  - Made `src/components/EngineDrawer.tsx` responsive: desktop keeps the 2-column macOS sheet (`w-[720px] h-[540px] flex-row`), while mobile renders a full-sheet vertical layout with a top Done header and horizontal scrollable tab pills so Settings and the Mobile Pairing card use 100% viewport width.
  - Compacted `src/components/Composer.tsx` on narrow mobile screens (`!props.desktop`) so Permission, Thinking, and Web controls render as compact icon-only circular pills (`w-8`), restored `px-2.5` auto-width on the model selector pill to prevent text overlap, and restricted `<Input autoFocus={props.desktop} />` so mobile cold launch does not auto-pop the soft keyboard.
  - Wired native `keyboardFrame()` + `safeArea()` bottom padding in `App.tsx` and compact keyboard-open layout in `src/components/WelcomeStage.tsx` so the mobile Composer and send toolbar always stay unobstructed above the soft keyboard on both Android and iOS.

## Affected Files
- `relay/wrangler.jsonc`
- `relay/README.md`
- `src/gateway.ts`
- `App.tsx`
- `src/components/WelcomeStage.tsx`
- `src/components/EngineDrawer.tsx`
- `src/components/Composer.tsx`

## Verification
- `curl -sS https://stoa-relay.chaxus.com/health` -> `{"ok":true,"service":"stoa-relay"}`
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 39/39 passed
- Verified live on iOS Simulator (`iPhone Duo`, iOS 27.1) via `nsh run --target ios`
- Built `.nsh/out/Stoa.apk` (`arm64-v8a, armeabi-v7a`) and verified cold launch, Settings, and soft-keyboard avoidance on Android Emulator (`Pixel_API_35`, Android 15)
