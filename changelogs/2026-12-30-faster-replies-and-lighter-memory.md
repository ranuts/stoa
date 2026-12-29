# Faster first replies, less sent to the phone, less kept in memory

## Added

- **Back to the newest message.** Away from the end of a conversation, a round button on the desktop goes back
  to it.

## Faster

- **CLIs start while the question is typed.** The program and its session are opened in the background, and the
  turn uses them. Measured with Claude Code, opening a session takes about 0.6 seconds. A session opened this
  way is used once and for five minutes at most.
- **The start does not wait for external services.** Gateway and local model start while MCP services connect.
- **A phone receives only the new part of a reply.** On Wi-Fi it says what it has. Through the relay, parts are
  only sent while every connected phone has said that it can read them, and the whole text goes out again about
  every 10 seconds. Older phones and desktops keep exchanging the whole text. The relay itself did not change.
- **Conversations that are not used leave the memory.** The 12 used last stay, as do those that are open, being
  answered, waiting or shown on a phone. Only what is saved is released, and it is read again when opened.
- **Typing saves the drafts alone.** They moved from the index to `drafts.json`; earlier drafts are taken over.
  The search text in the index was not used by anything and is gone.

## Fixed

- A phone could leave a CLI's plan mode by setting Look only itself for a moment.
- What a CLI said of its own mode is remembered, so the limits for phones hold right after a start too.
- A CLI in its plan mode is not replaced by another provider when it fails or cools down.
- Look only that a phone set can still be lifted by the phone after a restart of the app.
- An `Authorization` header in `mcp.json` is no longer replaced by the GitHub CLI's account.
- An app that cannot connect can be disconnected, a second click does not start a second sign-in, and a sign-in
  whose first connection fails leaves no token behind. Disconnecting an app that was written into `mcp.json` with
  headers or tool choices only turns it off.
- After "clear all credentials", listed apps stay off until they are connected again.
- A gateway that fails while it restarts is tried again, and a restart by hand keeps the token its clients have.
- Cleaning up pictures waits for saving, so it cannot take one that is just being sent.

## Known limits

- The mode of a CLI that has never answered in Stoa is unknown until its first turn.
- When a pairing reset fails while the gateway starts, the gateway stays off and says so. Starting it by itself
  could bring back the credentials of a phone that was just removed.
