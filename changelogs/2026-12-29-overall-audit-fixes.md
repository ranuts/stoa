# 2026-12-29 — Fixes from the overall audit

## Summary
Everything found in a second full audit: CLI models and permissions, repeated work after a failure, remote access, storage, performance and overflowing text.

## CLI models and permissions
- A CLI model now follows the permission mode its user configured in that program on this computer. "Ask" limits it only when it is chosen while a CLI model is active; read-only always does. The composer shows the mode in effect, and Settings → Privacy has the choice.
- Phones know no such mode. They see `auto` while a CLI follows its own setting, and choosing "ask" on a phone limits the CLI for real.
- The chosen model is set with `session/set_config_option`, because `claude-agent-acp` does not know `session/set_model` and the error was swallowed. A model that is refused is reported together with the one that answers.
- Turning thinking off gives back the user's own effort instead of forcing `low`.
- High-risk requests of a CLI are shown as high-risk, also in the shape `claude-agent-acp` sends: no tool name, only the command.
- After a CLI used a tool, a failure ends the reply. It is not run again, neither without the resumed session nor by another provider.
- Leaving a subscription for a provider that bills per use asks first. A scheduled task does not switch, as nobody may be there to answer.
- Stopping while a reply is prepared, such as during the web search, leaves a stopped reply instead of an empty one.

## Remote access
- Text typed on the remote screen is refused unless macOS says the Mac is unlocked, and never stays on the clipboard. Phones send Enter only after the text was accepted.
- Of the slash commands, a phone runs only `/compact` and skills with text. The others act on the computer's window, models or microphone.
- Prompts carry a `requestId`, so a prompt sent again after a lost answer runs once. After a restart of the gateway in between it can still run twice.
- Prompts and pictures over the limits are refused with a reason instead of being cut.
- One phone closing the screen view does not end it for another. The LAN address follows a change of Wi-Fi. Selecting a model that is gone changes nothing.

## Storage and performance
- `index.json.bak` restores settings and titles when the index is damaged. It holds no text of a conversation.
- Checkpoints no longer hash pictures or serialize unchanged messages again: 811 ms to 1.5 ms with three 2 MB pictures.
- Pasting a 2 MB picture encodes in 0.8 ms instead of 303 ms. Token counts are kept per message.
- Long open blocks are drawn less often while they stream.
- Memories are scoped by the full path of the folder. Entries that only know a folder name still apply.
- KV snapshots are deleted with their conversation and on eviction.
- `singleInstance` keeps a second copy from starting on Windows and Linux.
- Quitting saves before it finishes pending deletes. The index names threads whose files are still to be deleted, so they do not come back.

## Interface
- API keys are checked when they are pasted, or on leaving the field, and shown as accepted, refused or not checkable. Only a provider that is known to check keys on its own address can accept one. A key goes only to the address set for its provider.
- Formulas are written as readable text (`ŷᵢ` instead of `hatyᵢ`) and wrap. Commands keep their underscores, and `$HOME/bin:$PATH` is no formula.
- Long titles, model names, paths, formulas and notices stay in their row. `long-names.test.ts` opens seven pages at four widths and fails when anything leaves its parent or covers its neighbour.
- Notices show their whole text, for 3.5 to 30 seconds depending on its length.
- The files panel previews up to 1,000 lines, says which part is shown, and tells how many entries are left out. Failed saves say why.
- A CLI that needs a sign-in offers the command to copy and is looked at again when the window gets the focus.

## Not tested
The sandbox probe on a real desktop was not repeated after the last changes. Never tried: real phones, a Mac that is really locked, Windows and Linux.
