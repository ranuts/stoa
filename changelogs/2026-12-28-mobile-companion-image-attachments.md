# Mobile Companion Image Attachments

Date: 2026-12-28

## Highlights

Enabled end-to-end image attachment sending from Mobile Companion (iOS/Android) to paired Desktop Stoa over both LAN Wi-Fi and Cloudflare Relay, including desktop CLI/ACP backends (`claude`, `codex`, `gemini`, `agy`, `opencode`):

- **Shared Protocol & Gateway Validation** (`packages/core/src/protocol/gateway-protocol.ts`, `apps/gateway/src/commands.ts`, `apps/stoa/src/gateway-script.ts`):
  - Extended `RemoteIncomingCommand` (`prompt`) with optional `images?: ImageAttachment[]`.
  - Added strict `sanitizeRemoteImages()` validation in `apps/gateway/src/commands.ts` (allowlisted raster MIME types, strict `data:<mime>;base64,` prefix & base64 character check, max 4 images, per-image 2M-char & total 6M-char caps) and allowed image-only remote prompts.
  - Rebuilt embedded `apps/stoa/src/gateway-script.ts`.
- **Relay Payload Capacity** (`apps/relay/src/index.ts`, `apps/relay/index.test.ts`):
  - Raised `MAX_MOBILE_PAYLOAD_BYTES` from `256 KB` to `2 MB` (matching `MAX_DESKTOP_PAYLOAD_BYTES`) so E2EE-encrypted prompts with compressed mobile images pass through the self-hosted relay.
- **Desktop Receiver & Mobile Sender** (`apps/stoa/src/gateway.ts`, `apps/stoa/src/controllers/remote-command-handler.ts`, `apps/stoa/src/remote-client.ts`, `apps/stoa/src/controllers/turn-controller.ts`):
  - Forwarded `images` through the desktop gateway stdout event parser into `dispatchRemoteCommand` → `ctx.sendPrompt(cmd.text, cmd.sessionId, cmd.images ?? [])`, where CLI/ACP backends automatically pass inline images or materialize private temp files.
  - Removed the `remote.imagesStayHere` block in `turn-controller.ts`, attached images optimistically to the mobile message, passed them to `sendRemotePrompt`, restored them on send failure, and increased LAN HTTP timeout for large payloads (>64 KB).
- **Mobile Composer UI** (`apps/stoa/src/components/ComposerPopovers.tsx`):
  - Exposed **Attach Images** and **Paste Screenshot** inside the `+` sheet even when paired in Remote Mode.

## Verification

- Added regression tests in `apps/stoa/src/controllers/remote-command-handler.test.ts` and `apps/stoa/src/remote-connection.test.ts`, and updated `apps/relay/index.test.ts`.
- Passed `bun scripts/verify-quality.ts`, `bun run typecheck:packages`, `bun run typecheck:apps`, `bun run test:packages`, `bun run test:relay`, `bun run eval:harness`, `bun run check`, and `bun run test`.
