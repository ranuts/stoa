# States in words, and answers where they are typed

## Conversations

- While the assistant asks a question, what is typed in the message field answers it. A request that has to be decided first still comes first. Attachments stay for the next message.
- ⌘N and ⌘L close the settings and the search before they act; the change used to happen behind them.
- The state of a conversation is part of what a screen reader says for its row.

## Phone

- "Connecting to …" and "Can’t reach …" are told apart. A conversation that cannot be shown says why and has a "Try again" button; so does the first page.
- The list names each state in words: waiting, working, not finished, new result.
- The list and the search say how many older conversations are only on the computer.
- On a paired phone, "Turn web search on or off" and "Change model" on the search page act on the computer, and report only what it accepted.
- Return makes a new line in the message field. The pairing fields open a fitting keyboard.
- When the connection breaks right after a request such as a commit, the phone says that it is not confirmed yet and shows what came of it, also a refusal, once it is connected again.

## Nothing lost

- Commits made in the separate copy of a conversation go on a new branch of the project, named in a notice, before the copy is removed or after it is merged. The assistant is told not to commit there. Discarding the copy or deleting the conversation discards its commits too.
- Quitting ends the answers of the AI programs for good: none is asked a second time another way, and nothing that waited starts. The same holds for the restart after an update.
- Undo, and what a phone shows of a reply, wait for the backups after a restart instead of calling them missing.

## Less work

- A phone is sent the threads in parts: only messages and steps that changed. A reply with ten steps took 50 KB instead of 4.9 MB in a synthetic test with two threads of 60 messages. Older phones, and a phone that missed a part, get everything.
- Looking at a reply again, and the end of that, no longer send the threads.
- Line counts are kept per change. Undoing 40 files with the result on screen took 0.8 s instead of 34 s.
- What the computer sends and what the phone does with it are files of their own: `desktop-push.ts` and `phone-sync.ts`.
