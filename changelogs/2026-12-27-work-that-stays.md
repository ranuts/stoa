# Work that stays after a restart

## What Was Missing

- Undo was lost at a restart, and undo of a failed edit could write old content over later work.
- Drafts, attached documents and pictures were gone after a restart.
- A scheduled task that failed waited for its next time, and each run made a new thread.

## What Changed

- **Undo is kept on disk for 7 days** or until its thread is deleted. A failed edit has none, and a file changed since is left alone. A file over 2 MB says that it is too large to undo.
- **Drafts, documents and pictures are saved with their thread.** What cannot be read any more is named.
- **A failed scheduled task is tried again after 2, 10 and 30 minutes**, unless the user stopped it, and each task has one thread. A new run starts afresh: it gets the last result and a short digest of older ones.

## Verification

- `nsh check`, `nsh test`, the gateway end-to-end script on Bun and Node, `scripts/verify-quality.ts` and `nsh build` pass. A task that waits for an approval still holds back later tasks.
