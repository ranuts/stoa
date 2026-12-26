# Phone: one chat page with a side menu, no bottom tabs

The phone is a window onto the paired computer: chat here, run there.

- The three bottom tabs are gone. Threads, the computer, notifications and settings are in the side menu; a dot marks something that needs a look.
- Tapping the title picks the model, including automatic choice.
- New threads, answers to questions, opening old threads and stopping one thread are sent to the computer (`answer`, `load_session`, `abort` with a thread id). The gateway rejects thread ids that are not plain names.
- Approvals and questions appear above the composer; tapping a notification opens its thread.
- Settings that did nothing on a paired phone (models, memory, permissions, queue or interrupt) are no longer shown there.

- A request that arrives while a menu or sheet covers the chat raises a notification.
- A thread the computer cannot read says so instead of loading forever.
- `prompt` and `abort` commands with a malformed thread id are refused.

The phone and the computer both need this version. A phone paired with an older computer says so when a new chat is started.

## Verification

- The phone flow ran headless with stand-ins for the mobile modules, against the real gateway with encrypted commands and a simulated desktop.
- No real phone, relay or push notification was tested.
