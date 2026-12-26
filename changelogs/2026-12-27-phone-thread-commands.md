# Commands for one thread from a paired phone

- A phone can answer a question (`answer`), ask for a thread the computer has not read yet (`load_session`), and stop one thread (`abort` with its id).
- Commands with a malformed thread id are refused, so an id can never become a path.
- Notifications show a short plain-text preview, and tapping one can open its thread.

## Verification

- The gateway end-to-end script covers accepted and refused commands. The relay's push wording takes effect after the relay is deployed again.
