# Full Audit Hardening: 5G Relay Peer Management, Revocation UX, Mobile/Desktop UI Fixes & CI Guards

## Highlights

- **5G Relay Many-to-Many Peer Tracking & Revocation (`relay/src/index.ts`, `src/gateway-script.ts`, `src/remote-client.ts`)**:
  - Mobile now persists its `clientId` in `Storage` (preventing force-quit revocation bypass) and sends `clientId`, `deviceName`, and `platform` on 5G Relay WebSocket connections as well as LAN requests.
  - Cloudflare `StoaRoom` DO stores mobile peer metadata via `serializeAttachment()`, pushes live `{ type: "peers", peers }` updates to Desktop on join/leave/reconnect, and handles desktop `{ type: "revoke_peer", clientId }` by closing matching mobile sockets with code `4003` and blocking re-join.
  - Gateway merges LAN + Relay peers and forwards `revoke_peer` to the Relay WS.
- **Clean Revocation/Unauthorized Handling & Safe Token Rotation (`src/remote-client.ts`, `src/controllers/lifecycle-controller.ts`, `src/controllers/engine-actions.ts`, `src/controllers/remote-bridge.ts`)**:
  - Added typed `RemoteHttpError` (`status`) and WS close code `4001`/`4003` handling so revoked or reset phones stop infinite polling/reconnecting immediately and display a clear bilingual re-pair notice.
  - `handleResetPairingCode()` and `handleSaveCustomRelayUrl()` now preserve the Developer API `authToken` (keeping Claude Code / Cursor / MCP connected) and flip `gatewayRunning` cleanly so Desktop's pairing QR regenerates immediately.
  - Re-pairing the same desktop over 5G Relay now replaces the stale room entry instead of accumulating duplicate devices.
- **Desktop & Mobile UI / Gesture / BackHandler Fixes (`App.tsx`, `EngineDrawer.tsx`, `ApprovalModal.tsx`, `AskUserModal.tsx`, `TopBar.tsx`, `RemoteScreenModal.tsx`, `NotificationCenterModal.tsx`, `SourcesDrawer.tsx`, `MobileRemoteHub.tsx`)**:
  - Added `pendingApproval`, `pendingAskUser`, `pendingWebSetup`, and `activeSourcesPanel` to Android `BackHandler` and `tabBarHidden()`; guarded left-edge Sidebar swipe against active overlays; fixed `onOpenCloudSetup` to route via `openDrawer("models")`; gated pairing success haptics on actual parse success; auto-expanded manual pairing input when arriving from `WelcomeStage`.
  - Fixed Desktop Settings `↑`/`↓` keymap hijacking arrow keys inside Settings `<Input>` fields by binding only when `searchQuery()` is non-empty.
  - Added `max-h-full` overflow containment on mobile `ApprovalModal`/`AskUserModal` so soft keyboards never push headers off-screen, and cleared stale approval feedback on dismiss.
  - Balanced mobile `TopBar` with a 44px Remote Screen icon button; reset `RemoteScreenModal` `paused`/`zoomed` on close/switch with larger `h-9` header controls; added swipe-down dismissal to `NotificationCenterModal` and `SourcesDrawer`.
- **E2E & CI Hygiene (`scripts/test-gateway-e2e.ts`, `.github/workflows/build-all.yml`)**:
  - Switched `test-gateway-e2e.ts` from `node` to `bun -e` and waited for `__stoa_ready` (eliminating startup race).
  - Added git tag vs `package.json` version parity check in `build-all.yml`.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `bun scripts/test-gateway-e2e.ts`: live localhost Gateway E2E passes on Bun
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass (including `relay/index.test.ts`)
- Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa.apk`
