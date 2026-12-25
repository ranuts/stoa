# Mobile Remote Desktop Screen Viewer & Touch/Keyboard Control

## Highlights
- **On-Demand Mac Screen Streaming & Native Input Synthesis (`src/gateway.ts`)**:
  - Added zero-dependency macOS screen capture (`screencapture -x -t jpg -C` + `sips -Z 1280` JPEG ~40–80 KB/frame) and CoreGraphics/System Events input synthesis (`click`, `double_click`, `right_click`, `scroll`, CJK-capable `type` via `pbcopy` + `⌘V`, and special/modifier `key` shortcuts) with safe env-var/argv passing and zero regexes.
  - Streams frames only while Mobile opens the Remote Screen viewer (~1.3 FPS non-overlapping, fast 220ms refresh after each tap/input, automatic stop on close / WS disconnect / 3-min idle timeout) so idle usage costs 0 quota.
  - Exposes direct LAN HTTP endpoints (`GET /stoa/v1/screen/frame`, `POST /stoa/v1/screen/input`) alongside WebSocket Hibernation relay passthrough.
- **Zero-Storage Relay Passthrough (`relay/src/index.ts`)**:
  - Added ephemeral `screen_frame`, `screen_control`, and `screen_input` forwarding over WebSocket Hibernation with zero DO storage writes and automatic `screen_control: stop` broadcast when the last mobile viewer disconnects.
- **Mobile Interactive Remote Screen Viewer (`src/components/RemoteScreenModal.tsx`, `src/components/TopBar.tsx`, `src/remote-client.ts`)**:
  - Added a live Remote Screen entry button in Mobile `TopBar` when paired with Desktop.
  - Built full-screen dark `RemoteScreenModal` with exact normalized `(x, y)` tap mapping via `onLayout` + `PressEvent.position`, single-tap left-click, double-tap double-click, long-press right-click, visual tap ripple feedback, scroll/sync/pause controls, and a `keyboardFrame()`-aware bottom input bar with quick-key pills (`⏎`, `Esc`, `Tab`, `⌫`, `⌘C`, `⌘V`, `⌘Z`, arrows).

## Affected Files
- `relay/src/index.ts`
- `src/gateway.ts`
- `src/remote-client.ts`
- `src/components/RemoteScreenModal.tsx`
- `src/components/TopBar.tsx`
- `App.tsx`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 45/45 passed
- Deployed updated `relay/` to Cloudflare Workers (`https://stoa-relay.chaxus.com`)
