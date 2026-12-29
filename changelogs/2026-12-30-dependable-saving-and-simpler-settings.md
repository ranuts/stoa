# Dependable saving, honest limits and fewer settings

## Fixed

- **Large pictures no longer stop saving.** The runtime writes at most 8 MiB per file. One picture beyond that
  made every later save of all conversations fail. Pictures are now stored apart from the text, in several
  files where needed, and a conversation that cannot be saved no longer holds up the others; its title is
  shown.
- **Deleting a conversation deletes its pictures**, unless a branch of it or the message being written still
  uses them.
- **Projects outside the home folder.** CLIs silently worked in the home folder instead. Choosing such a folder
  is now refused, and a CLI turn there says why it does not start.
- **"Changes" after a stop or an error** lists the files that were already changed.
- **The gateway starts again by itself** when its process ends (after 1, 5, 30 and 120 seconds), with the same
  token. If it does not stay up, a notification says so.
- **`search_workspace` names what it did not read**: files over 512 KB, unreadable files and, when nothing was
  found, skipped folders.
- **A phone cannot loosen what was set at the computer.** Look only that was set at the computer is only lifted
  there. While the selected model may only look, a phone can only choose another one that may only look; this
  also covers a CLI in its plan mode.

## Simpler

- GitHub and Context7 are kept with the user's own MCP services: both can be connected at once, they connect
  again at start, and they can be disconnected. Sign-ins of earlier versions are taken over. An app connected
  in an earlier version has to be connected once more.
- "Automatic" chooses the model and leaves the chosen thinking level alone.
- With a CLI selected, temperature and length are hidden, and style, JSON-only, apps and local tools say that
  they have no effect.
- The menus keep the common actions. Theme, language, automatic model, local files, battery mode and gateway
  are in Settings only. "Save / Restore model state" is gone; the automatic state per model stays.

## Known limits

- The text of a single conversation beyond 8 MiB cannot be saved; a notice says so.
- A CLI's plan mode is known by its name (`plan`, `read-only`).
