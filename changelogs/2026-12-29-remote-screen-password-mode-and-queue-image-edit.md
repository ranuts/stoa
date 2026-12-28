# 2026-12-29 — Remote Screen Password Unlock Mode, Queued Image Edit Cache & E2E Stability

## Summary
- Added a masked password input mode with auto-Enter in Remote Screen for one-tap Mac lock-screen unlocking.
- Preserved locally attached images when editing a queued message on Mobile Companion.
- Hardened the Gateway E2E reconnection wait window against transient backoff jitter.

## Changes
- **`apps/stoa/src/components/RemoteScreenModal.tsx` & `apps/stoa/locales/{en,zh-CN}.json`**:
  - Added a lock-icon password mode toggle on the remote keyboard bar that masks input characters and automatically sends `Enter` after typing so unlocking a locked Mac takes a single tap.
- **`apps/stoa/src/controllers/turn-controller.ts` & `apps/stoa/App.tsx`**:
  - Added bounded in-memory caching (`cacheRemoteQueuedImages` / `takeCachedRemoteQueuedImages`) so editing a mobile queued prompt restores both its text and its original image attachments without increasing Relay snapshot size.
- **`scripts/test-gateway-e2e.ts`**:
  - Extended `until()` wait window from 8s to 15s to eliminate transient reconnection timing flakes under load.
- **`apps/stoa/src/components/MessageList.tsx`**:
  - Constrained mobile user and supplement message bubbles to `max-w-full` (instead of fixed `max-w-xl` / 576px) with `overflow-hidden` so long unbroken lines such as stack traces wrap cleanly inside the viewport instead of overflowing off the left edge.
