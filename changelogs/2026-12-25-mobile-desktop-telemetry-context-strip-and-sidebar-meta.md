# Mobile Live Desktop Telemetry, Chat Context Strip & Sidebar Session Metadata

**Date:** 2026-12-25

## Highlights

- **Extended Desktop Snapshot & Remote Permission Control (`src/gateway.ts`, `src/gateway-script.ts`, `src/remote-client.ts`, `src/controllers/lifecycle-controller.ts`)**:
  - Extended `RemoteDesktopSnapshot` with `permissionMode`, `engineRssMb`, `contextOccupancyLabel`, `activeToolLabel`, and `mcpServerCount`, plus real-time RTT latency measurement (`rttMs`) in `fetchRemoteDesktopStatus`.
  - Added E2EE & LAN `set_permission` remote command (`POST /stoa/v1/set-permission` + WS command) so Mobile can cycle Desktop's permission mode (`Ask` / `Auto` / `Read-only`) in one tap.
  - Hydrated `generatingSessionId` on Mobile from `RemoteDesktopSnapshot` so active generation and pending approval indicators stay synced across Chat, Remote Hub, and Sidebar.
- **P0 — Mobile Chat Context Strip (`App.tsx`)**:
  - Added a compact single-line status strip directly under the mobile `TopBar` when connected to Desktop: shows mounted workspace basename (tap for full path), live Desktop activity (`Thinking…` / `Running <tool>…` / `Generating…`) with a 1-tap **Stop** button, and a tappable remote permission pill.
- **P1 — Mobile Remote Hub 2×2 Desktop Telemetry Dashboard (`src/components/MobileRemoteHub.tsx`)**:
  - Upgraded the connected Desktop card with a 2×2 live telemetry grid: **Active Model** (tappable to open `RemoteModelSheet`), **Workspace** (tap for full path), **Engine & Context** (RSS memory / Cloud mode + context occupancy / MCP count), and **Permission & Link** (tappable to cycle permission + `E2EE`/`LAN` & RTT `ms`).
  - Enhanced top banners to show exact pending approval tool + summary and a live green running banner with 1-tap **Stop**.
- **P2 — Mobile Sidebar Session Metadata (`src/components/Sidebar.tsx`)**:
  - Added connected desktop name & ready-model count caption in the mobile Sidebar header.
  - Added second-line metadata on mobile session rows: relative timestamp (`Just now` / `5m ago` / `2h ago` / `M/D`), message count, and live `Running…` / `Waiting approval` status tint.

## Affected Files

- `src/gateway.ts`
- `src/gateway-script.ts`
- `src/remote-client.ts`
- `src/store/useAppStore.ts`
- `src/controllers/lifecycle-controller.ts`
- `src/components/MobileRemoteHub.tsx`
- `src/components/Sidebar.tsx`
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
