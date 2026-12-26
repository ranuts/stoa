# Stop Losing Threads on Restart, Damage and Pairing

## Highlights

- **Startup and New Thread keep threads that are not loaded yet**: both treated a lazily loaded thread as empty, so all but the 12 most recent could be dropped or reopened as "new".
- **Read failures never turn into empty threads**: an unreadable file is reported and left untouched, a damaged `index.json` is kept as `index.json.corrupt-*`, and threads are rebuilt from `threads/`. Threads missing from the index come back.
- **Save failures are shown** instead of being swallowed, and long agent turns are checkpointed every 3 s.
- **Paired desktop threads stay separate** from the phone's own: they are not persisted, and unpairing restores the originals.
- **Exports read the full thread** before writing it.

## Verification

- `src/persistence-safety.test.ts` covers a restart with 30 threads, a damaged index, an unreadable thread, a failed save and desktop mirroring.
