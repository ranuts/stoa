# Live Claude models with versions, and fixes for silent failures

## Claude Code models

- The model lists showed a fixed `sonnet`, `opus`, `haiku`. Stoa now asks the installed Claude Code which models
  the account has, so new models and versions appear without a Stoa update: "Opus 5.6" instead of "opus".
- The request is the `initialize` message of `claude -p --input-format stream-json`. It starts no turn, and runs
  with the user's hooks and MCP servers off. The answer is kept for an hour, or until Claude Code is updated or
  another account signs in.
- An alias is still what gets selected, so it follows the newest version. New connections and failover still start
  with the model in `~/.claude/settings.json`, or Sonnet.
- Superseded models are under "Show all" on the phone and in Settings, and found by search in the desktop menu.
- A Claude Code that cannot answer keeps the three aliases.

## Fixes

- "Clear temporary files" no longer deletes the backups that undo needs.
- Phone: switching to, pairing or removing a computer no longer leaves the previous computer's threads and models
  on screen, where a prompt would have gone to the other computer.
- Compare: switching the model clears the answer, which could be adopted under the wrong model's name. An answer
  that reached the length limit says so.
- Attachments that cannot be read are named. An unpaired phone no longer attaches a PDF or Office file as raw bytes.
- Web app: the message field keeps focus, text and cursor when an answer starts or ends, also in the middle of a
  Chinese or Japanese word, open settings keep what
  was typed, and the page no longer jumps down while reading. Skipped and shortened files are named.
- Voice: the hint names ffmpeg only, as an installed SoX is not found on every system.
- Scheduled tasks: "Last run" shows the date unless it was today.
- Tests no longer leave `stoa-turn-test-*` folders in the home folder.

## Checks

- New tests for the model list, its fallback, the phone's list, pairing, storage, attachments and dates.
- Model discovery was run in a real NSH app on macOS against Claude Code 2.1.357: 15 models, 1.7 s, then 0.1 s cached.
- The web app was compared before and after in headless Chrome with a streaming test server.
- Not tested: Windows and Linux, and the phone's list on a real phone.
