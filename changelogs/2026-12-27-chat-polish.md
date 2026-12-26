# Chat Polish

## Highlights

- **Fast models are no longer slowed down**: output was shown at 95 characters per second at most. The display now stays within about half a second of the model, and long replies are no longer rescanned from the start.
- **Deleting a thread by shortcut takes a second press**, since it cannot be undone.
- **The workspace follows the thread** however it is opened, not only from the sidebar.
- **Notices and screen reader labels are translated**, and the tool detail toggle has a name.
- A prompt that could not reach the desktop is put back into the phone composer.

## Verification

- `src/stream-smooth.test.ts` checks display speed and that incremental parsing equals a full parse.
- `nsh check` and `nsh test` pass.
