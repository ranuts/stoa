# 2026-12-27 — Prevent Scheduled Task Approvals From Starving Later Scheduled Tasks

## Highlights

- **Non-blocking scheduled approval/question yield (`src/controllers/scheduler.ts`)**:
  - Added `SCHEDULED_PROMPT_TIMEOUT_MS` (5 minutes) and `releaseStalledScheduledPrompt()`.
  - When an unattended scheduled task stays blocked on `pendingApproval` or `pendingAskUser` for at least 5 minutes **and** another scheduled task is due (or ready for retry), the stalled prompt is safely denied/closed so later scheduled tasks can proceed without executing any unapproved tool call.
  - Interactive user chats and solo scheduled tasks (with no other task due) are never auto-dismissed.
- **Quiet startup auto-warm guard (`src/controllers/engine-actions.ts`, `src/controllers/lifecycle-controller.ts`, `App.tsx`)**:
  - Background startup auto-warming now checks `engineInstalled()` first and skips silently when `llama-server` is not yet installed, instead of forcing open the Engine Settings modal over the workbench on launch for machines with existing HuggingFace/Ollama GGUF caches.
- **Bun 1.5.0 toolchain alignment (`src/gateway-script.ts`, `.github/workflows/*.yml`)**:
  - Rebuilt `src/gateway-script.ts` with `bun gateway/build.ts` and aligned `BUN_VERSION` in CI workflows to `1.5.0`.
- **Regression tests (`src/scheduler.test.ts`)**:
  - Verified scheduled approval timeout handoff to a due peer task and verified interactive user chats remain untouched.

## Verification

- `bun scripts/verify-quality.ts`: passed
- `bun run test:e2e`: passed
- `nsh check`: 0 errors
- `nsh test`: 384/384 passed
