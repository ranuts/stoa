# Keep the record, send what fits, ask before outside actions

## What Changed

- **Compacting no longer rewrites a thread.** Every message stays; only what the model receives is shortened.
- **History is cut by the size of the model's context**, not by a fixed length.
- **Attached files are sent whole when they fit.** Otherwise a notice says how much was left out.
- **An approval shows the whole command or change**, or says how much it hides.
- **Connected tools that delete, send, publish or pay are high risk**, and a session grant covers the same arguments only. A tool that reads and then does something else is asked about.
- **`open`, `osascript`, `launchctl` and names of credential files count as high risk** in shell commands.
- **A long tool output is cut once**, with its start, its end and the path of the full text, which the model can read.
- **A call may be repeated after a change succeeded**; an unchanged repeat is still stopped.
- **An answer whose connection ends early is kept and marked as interrupted**, and a tool call that did not arrive whole is not run.

## Verification

- `nsh check`, `nsh test` and `scripts/verify-quality.ts` pass. New tests run whole turns against a fake model.
- An interrupted Anthropic stream and real CLI runs were not exercised.
