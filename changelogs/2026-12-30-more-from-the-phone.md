# More from the phone, and conversations from the terminal

## What changed

- **Conversations from the terminal.** The command palette and the home page list the conversations held with the
  signed-in command-line programs outside Stoa. Opening one makes it a thread in its own folder, and the program goes on
  with everything it knows. A thread that went on in the terminal gets what was said there since. A paired phone lists
  and opens them from its sidebar, but not while the computer may only look and the program could do more.
- **Alerts for a locked phone.** Settings → Alerts takes a push address, such as one of Bark or ntfy. Only general words
  ("Waiting for you") are sent there, never the title or text of a conversation. The address is kept in the keychain.
  With Stoa's window in front, the alert is sent a minute later if nobody touched the computer since.
- **Folder of a new conversation.** On the phone, the folder is shown above the text box and can be changed to another
  one the computer has worked in. The gateway and the computer both refuse any other folder.
- **Changes on the phone.** Undo a file or all of them, commit, comment on a line, and merge or discard a separate copy.
  All of this is refused while the computer may only look.
- **Commit from the result card.** Commits the files the reply changed, as they are now, and nothing else that changed
  or is staged. With GitHub's `gh` it can open a pull request; from the main branch that gets a branch of its own.
  Hooks run as usual. A failed pull request can be tried again without a second commit.
- **Keyboard.** Opening the phone's sidebar, a menu or a page closes the keyboard, which covered the entries at the bottom.

## Decisions

- The programs' own `session/list` and `session/load` are used, not their files, so nothing depends on how they save.
- Real Apple push is not possible from the app: NSH gives no device token.
- A phone hears what came of a request through the next state of the computer, and shows it only
  when it is about something that phone asked for.
