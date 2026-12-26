# Queued Commands Stay in Their Thread

## Highlights

- `/clear`, `/compact`, `/export` and `/remember` that waited in the queue apply to the thread they were typed in, not the one open when they run.
- Queued skills keep their images and workspace. Queued and phone commands no longer empty the composer.
- The second press of the delete-thread shortcut works: the first press no longer moves the focus to the composer.

## Verification

- `nsh test` covers a queued `/clear` with another thread open, the shortcut's two presses and what unpairing leaves behind.
