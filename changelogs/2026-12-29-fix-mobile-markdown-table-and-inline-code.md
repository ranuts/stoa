# 2026-12-29 — Fix Mobile Markdown Table Column Layout & Nested Inline Code

## Summary
- Fixed Markdown tables on mobile (iOS/Android) where `flex-1` + `min-w-full` inside horizontal `<Scroll>` caused Yoga to stretch each column to the full viewport width, pushing columns 2+ off-screen and creating large empty row gaps.
- Fixed nested inline Markdown such as `` **`@stoa/app`** `` and `**[label](url)**` rendering literal backticks or raw link syntax.

## Changes
- **`apps/stoa/src/components/MarkdownBlocks.tsx`**:
  - Added `computeTableColumnWidths()` to compute deterministic per-column pixel widths (88–240 px, CJK-aware) from cell content.
  - Replaced `flex-1 min-w-28` and `min-w-full` inside horizontal `<Scroll>` with explicit `width` + `shrink-0` on table header/body cells and the inner table container, and wired `onOpenWorkspaceFile` into table cell inline runs.
- **`packages/core/src/markdown.ts` & `packages/core/src/core.spec.ts`**:
  - Updated `mapInlines()` to unwrap inline `code`, `link`, and `math` tokens nested inside `strong`/`italic` spans, with regression tests.
- **`packages/core/src/protocol/gateway-protocol.ts`, `apps/stoa/src/remote-sessions.ts`, `apps/stoa/src/controllers/lifecycle-controller.ts`, `apps/stoa/src/remote-sessions.test.ts`**:
  - Preserved `images?: ImageAttachment[]` (budget-capped to 420 KB/message) in `RemoteDesktopSnapshot` serialization and mobile `applySnapshot()` hydration so photos sent from mobile or desktop stay visible on mobile after desktop sync.
- **`apps/stoa/src/controllers/turn-controller.ts`, `apps/stoa/src/controllers/lifecycle-controller.ts`, `apps/stoa/src/remote-client.ts`**:
  - Added immediate optimistic queued-bar feedback (`opt-q-*`) when sending from mobile while Desktop is generating, prevented stale snapshot wipes, raised Relay WS command ack timeout to 20s for >64 KB image payloads, and skipped restoring draft/images into the composer when Desktop already confirmed the prompt in `st.queued`.
- **Mobile Queued Message Controls (`gateway-protocol.ts`, `apps/gateway/src/commands.ts`, `gateway.ts`, `remote-client.ts`, `remote-command-handler.ts`, `App.tsx`)**:
  - Enabled **Send now (`steer_queued`)**, **Edit**, and **Cancel/Remove (`remove_queued`)** actions for queued messages on paired Mobile Companion, and raised queued preview sync limit from 200 to 4000 chars so editing restores full text.
- **Mobile Paired Computer Alias / Rename (`remote-bridge.ts`, `MobileRemoteHub.tsx`, `App.tsx`, `locales/{en,zh-CN}.json`)**:
  - Added inline rename/alias editing for both the active paired computer and other paired computers on the mobile Computers page, persisted via `saveRemoteDevices()`, and preserved custom aliases when re-pairing the same computer.
- **Additional Mobile Companion Audit Fixes (`Composer.tsx`, `MessageList.tsx`, `remote-bridge.ts`, `remote-client.ts`)**:
  - Fixed Composer Send vs Stop button turning into Stop when attaching an image without text while generating.
  - Removed dead bottom margin inside image-only user message bubbles.
  - Cleared stale error/queue/approval/streaming state when switching paired computers.
  - Improved Relay WebSocket foreground resume (`check()`) to immediately open a fresh spare socket when the previous handshake was frozen in background.
