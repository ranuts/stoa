# Approvals for web access, readable errors and cheaper long conversations

## Security

- Opening an app or a link, and `fetch_url` to a site that neither the user named nor a search found, now ask first. In Auto, Chrome asks once per site.
- An MCP tool that calls itself read-only is not believed when its name starts with a word like "update" or contains one like "delete".
- The preview of a published page can no longer send requests to other sites or load pictures from them; scripts, styles and fonts still come from a few known CDNs. Shell commands still have an open network: only sending files and signing in are asked about.
- The configuration files of the AI programs (Claude Code, Codex, Antigravity) are protected like other credentials, and the list of credential files is more complete.
- Linux: commands in the sandbox cannot change the Git hooks and configuration of the workspace.

## Phone

- While no phone is connected through the relay, the desktop uploads its state every 30 seconds instead of at each change.
- The list of conversations is sent only when it changed, not at every step of a reply.
- When the computer runs a version that does not know a command, the phone says to update Stoa there.

## Long conversations

- A conversation too long for the model keeps the same shortened beginning from one question to the next, so the provider's or the local engine's cache still fits.
- The system prompt follows the language of the first request instead of changing with each question.
- Older pictures are left out of requests a few at a time; the newest always stay.

## Conversations

- Errors say what to do (sign in, check the key, top up, choose another model, wait), with the original text below. A failed request can be edited, and errors about keys or models open the settings.
- A stopped reply can be continued, retried or edited.
- Opening a search result goes to the message that was found. The list says how many results it leaves out.
- Undo brings back everything deleted in a row, not only the last deletion.
- "Search and retry" repeats the same request with its pictures instead of sending a second one.
- Dictation that fails keeps its recording: pressing the microphone again in the same conversation retries it.
- Quick Ask works with subscriptions (Claude Code, Codex, Antigravity), which only look and change nothing there, and says where the answer comes from.

## Storage and checks

- Settings that a newer version saved survive going back to this one. Data in a newer format is shown but not written over.
- `bun run verify:all` runs every check, several at a time. A pre-push hook runs it before each push; `bun install` turns the hook on. Publishing an update runs the same checks.
- The scripts are type-checked (except the wrappers around `packages/eval`), and a stale `gateway-script.ts` fails `verify`.
- Unused functions and texts are gone.
