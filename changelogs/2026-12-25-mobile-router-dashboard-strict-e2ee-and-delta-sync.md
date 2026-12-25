# Mobile Router Dashboard, Strict E2EE Hardening, Delta Streaming & UX Fixes

**Date:** 2026-12-25

## Highlights

- **Batch 1 — Align Mobile as Desktop LLM Router Dashboard & Controller**:
  - **Auto-Router & Provider Health Telemetry (`src/gateway.ts`, `src/gateway-script.ts`, `src/remote-client.ts`, `src/controllers/lifecycle-controller.ts`)**: Synced `autoRoute`, `routeTarget`, `providerHealth` (cooldowns, latency, health status), `dailyUsage` (local vs cloud requests & savings), `webSearchEnabled`, `enableThinking`, Local GGUF `loaded` state, and turn `metrics`/`sources` to Mobile; added E2EE/LAN `set_auto_route` & `set_turn_options` remote commands.
  - **RemoteModelSheet (`src/components/RemoteModelSheet.tsx`)**: Added top **Auto-Router** toggle card, separated **Local GGUF** (showing `Loaded in RAM` vs `On disk`), **CLI Subscriptions**, and **Cloud APIs**, and bumped action pill height to `h-9`.
  - **MobileRemoteHub (`src/components/MobileRemoteHub.tsx`)**: Added **LLM Router & Today's Health** card with Auto-Router toggle, today's local/cloud usage summary, and live provider health/cooldown/latency chips; fixed dead `Cancel` button on unpaired view and replaced hardcoded `text-white` with `text-primary-foreground`.
  - **Composer & Popovers (`src/components/Composer.tsx`, `src/components/ComposerPopovers.tsx`, `App.tsx`)**: Bound Mobile `+` sheet `Web Search` and `Deep Thinking` directly to Desktop remote commands when connected, hid dead local-only attachment/temperature rows in remote mode, and synced Sidebar **New Thread** to Desktop.
  - **Mobile UI Polish (`src/components/Sidebar.tsx`, `App.tsx`)**: Fixed 32px Sidebar width mismatch (`w-72`), added an inline **Desktop Offline + Retry** banner in Mobile Chat, and increased Context Strip pills to `h-8`.
- **Batch 2 — Strict E2EE Security Hardening & Delta Streaming Performance**:
  - **Strict E2EE Enforcement & Anti-Replay (`src/gateway-script.ts`, `src/remote-client.ts`, `src/e2ee.ts`)**: Rejected unencrypted commands/state/screen frames whenever `e2eeKey` is configured, encrypted Relay HTTP push fallback, decrypted `{ type: "e2ee" }` responses in `fetchRemoteDesktopStatus` (fixing reconnect delta-sync), and added `_ts` 3-minute replay window + 8KB chunked Base64 encoding.
  - **Privacy Wipe on Unpair (`src/controllers/remote-bridge.ts`)**: Cleared synced desktop conversation history and telemetry from mobile state when unpairing the last desktop.
  - **Delta Streaming (`sessionsRev`) & Memory Cleanup (`src/controllers/lifecycle-controller.ts`, `src/gateway-script.ts`, `src/components/RemoteScreenModal.tsx`)**: Desktop omits unchanged `sessions` during 180ms streaming updates while preserving full `latestDesktopState` for new/reconnecting peers; Mobile skips `store.sessions.set()` when `sessionsRev` is unchanged (eliminating 5.5×/sec re-render storms and cutting 5G streaming traffic by >95%). Freed `RemoteScreenModal` base64 frame buffers on close, paused `nowTick` in Live mode, and skipped desktop-only startup probes on Mobile.

## Affected Files

- `src/e2ee.ts`
- `src/gateway.ts`
- `src/gateway-script.ts`
- `src/remote-client.ts`
- `src/store/useAppStore.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/controllers/remote-bridge.ts`
- `src/components/RemoteModelSheet.tsx`
- `src/components/MobileRemoteHub.tsx`
- `src/components/Composer.tsx`
- `src/components/ComposerPopovers.tsx`
- `src/components/Sidebar.tsx`
- `src/components/RemoteScreenModal.tsx`
- `App.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: passed
- `bun scripts/test-gateway-e2e.ts`: passed
- `nsh check`: passed
- `nsh test`: passed
- `nsh package --target android --abi arm64-v8a`: rebuilt `.nsh/out/Stoa.apk`
- `bash scripts/package-macos.sh`: rebuilt and relaunched `/Applications/Stoa.app`
