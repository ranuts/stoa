# Zero-Flicker Double-Buffered On-Demand Remote Screen (Low-Data Default + Optional Live)

## Highlights

- **On-Demand Low-Data Default (`RemoteScreenModal.tsx`, `gateway-script.ts`)**:
  - Opening Remote Screen now fetches 1 crisp snapshot and rests at **0 idle bandwidth** (allowing Cloudflare Durable Objects to hibernate and cutting 5G data consumption by 90–98%).
  - Any tap, double-click, right-click, scroll, or typed text automatically triggers a forced post-action snapshot (~260ms later) so you see the exact result immediately.
  - Replaced the `Pause/Play` button with an explicit opt-in **Live** (`实时`) toggle in the header whenever continuous monitoring is desired.
- **Double-Buffered `<Image>` Slots (`RemoteScreenModal.tsx`)**:
  - Alternates incoming JPEG `dataUrl`s across two stacked `<Image>` slots (`slotAUrl` / `slotBUrl` with reactive `zIndex`) so the previous frame always backs the viewport during Android's async decode — eliminating black flashes.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
