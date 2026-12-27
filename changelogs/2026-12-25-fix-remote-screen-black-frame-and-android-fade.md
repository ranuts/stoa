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
  - Added `wakeMacDisplay(seconds)` (`/usr/bin/caffeinate -u -t <sec>`, 8s throttled) and `isMacDisplayAsleep()` (`CGDisplayIsAsleep`, skipped during active 8s wake windows to avoid ~80–120ms per-frame `osascript` overhead in Live mode).
  - Added fast 12×8 BMP luma inspection (`isBlackBmpBuffer` + `isMostlyBlackJpeg`) triggered only for suspiciously tiny JPEGs (`< 24 KB`, zero overhead on normal frames), supporting both 24-bit BGR and 32-bit BGRA stride layouts and requiring both low peak and low average luminance (`maxCh < 10 && avg < 1.5`) so dark fullscreen terminals are never falsely rejected.
  - Added explicit `action: "wake"` handling in `executeScreenInput()` (only `wake` bypasses the 8s `caffeinate` throttle; normal taps/scrolls reuse the throttle), and unified post-input Relay frame refresh to `sendScreenFrameNow(true)` across both E2EE and non-E2EE sessions.
- **`src/components/RemoteScreenModal.tsx`, `src/remote-client.ts`, `locales/*.json`**:
  - Set `fadeDuration={0}` and `objectFit: "contain"` on both double-buffered `<Image>` slots.
  - Switched to true `onLoad`-gated double buffering (`opacity` + `zIndex` + `latestSlot` guard so stale slots cannot hijack `visibleSlot` during `1×`/`2×` zoom toggles) and wired `onError` with slot gating so decode failures surface visibly.
  - Added a 1-tap **Wake Mac & Retry** (`remote.wakeAndRetry`) button in the error state that resets stale error/frame slots via `batch()`, wakes Mac, and tracks its fallback snapshot timer in `clearInteractionTimers()`.
- **`src/remote-client.test.ts`**:
  - Added gateway invariant assertions plus behavioral BMP tests covering 24-bit black, 32-bit BGRA black (alpha = 255), black-plus-cursor, and dark fullscreen terminal prompts.

## Verification

- `bun scripts/verify-quality.ts`: passed
- `nsh check`: 0 errors
- `nsh test`: 78/78 passed
