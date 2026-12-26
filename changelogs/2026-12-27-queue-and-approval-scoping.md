# Queue, Stop and Approval Scoping

## Highlights

- **Clear Queue clears the queue**, not only its labels. Deleting a thread stops its turn and drops its queued prompts.
- **Prompts go where they were written**: a prompt for a deleted thread is no longer sent to the active one, and each thread uses its own workspace folder, fixed when the prompt is queued.
- **Draft and images are taken at send time**, so queued, scheduled and remote prompts never carry images you are still editing.
- **A queued slash command no longer blocks the rest of the queue.**
- **"Allow for this session" covers one thread** and is forgotten when the permission mode changes. Stopping a turn closes its open dialogs.

## Verification

- `src/modal-queues.test.ts` covers per-thread grants and dialog cancellation.
