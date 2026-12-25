# 2026-12-25 — Fix Remote Screen Black Frame on Android & macOS Asleep/Locked Display Capture

## Root Causes

1. **macOS Display Sleep & Silent Black JPEG Capture (`src/gateway-script.ts`)**:
   - The embedded Local AI Gateway held `caffeinate -i -s`, which kept the system awake while intentionally allowing the Mac display to sleep. When Mobile opened Remote Screen while the display was asleep, `/usr/sbin/screencapture` exited `0` and emitted a solid-black `1512×982` JPEG with no error, leaving Mobile showing `Live` over a pitch-black screen.
   - Similarly, if the Mac was locked or if macOS Screen Recording permission had been invalidated after updating an ad-hoc signed `Stoa.app`, solid-black captures were forwarded silently.
2. **Android `<Image>` 300ms Default Fade-In & Premature Double-Buffer Swap (`src/components/RemoteScreenModal.tsx`)**:
   - In `nsh`, `<Image>` defaults to `fadeDuration = 300` ms on Android (vs. `0` on iOS). Every Live frame update triggered a 300ms fade from transparent/black.
   - `applyFrame()` promoted `activeSlot` immediately upon assigning `slotAUrl`/`slotBUrl` before the back buffer finished decoding, and lacked `onLoad` / `onError` handlers and `objectFit: "contain"`.

## Fixes

- **`src/gateway-script.ts`**:
  - Added `wakeMacDisplay(seconds)` (`/usr/bin/caffeinate -u -t <sec>`, throttled) and `isMacDisplayAsleep()` (`CGDisplayIsAsleep`). Remote Screen captures and input events now wake the Mac display automatically before capturing.
  - Added fast 12×8 BMP luma inspection (`isMostlyBlackJpeg`) triggered only for suspiciously tiny JPEGs (`< 24 KB`, zero overhead on normal frames). When a black frame is detected, the gateway wakes the display and retries capture once automatically; if still black, it returns an explicit actionable error (locked display or Screen Recording permission needed).
  - Added explicit `action: "wake"` handling in `executeScreenInput()`.
- **`src/components/RemoteScreenModal.tsx`, `src/remote-client.ts`, `locales/*.json`**:
  - Set `fadeDuration={0}` and `objectFit: "contain"` on both double-buffered `<Image>` slots.
  - Switched to true `onLoad`-gated double buffering (`opacity` + `zIndex` promote the back buffer only after `onLoad` completes, keeping the front buffer fully visible with zero black flash) and wired `onError` so decode failures surface visibly.
  - Added a 1-tap **Wake Mac & Retry** (`remote.wakeAndRetry`) button in the error state.
- **`src/remote-client.test.ts`**:
  - Added regression assertions covering `wakeMacDisplay`, `isMostlyBlackJpeg`, and `action === "wake"` in `EMBEDDED_GATEWAY_SCRIPT`.

## Verification

- `bun scripts/verify-quality.ts`: passed
- `nsh check`: 0 errors
- `nsh test`: 77/77 passed
