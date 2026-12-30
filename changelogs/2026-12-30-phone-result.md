# The moment a task is done, on the phone

## What changed

- **The newest reply that changed files** ends with a card that shows all of it at once (`ResultCard`): what became of
  the task, the lines gained and lost in all and per file, the branch, and whether it is committed. A tap on a file
  opens its change. Earlier replies keep their short card.
- **The phone asks for this by itself** when such a reply ends, a thread is opened or the connection comes back
  (`createNewestResult`, with the existing `load_work`), and once a minute while a commit is offered, since it may be
  committed at the computer. It works with computers that were not updated.
- **Commit from the card**: the button opens only the form, with a suggested message. The card then says what is
  happening and which commit came of it. A message that was changed is kept when the commit is refused.
- **One motion**: the mark pops in, one ring leaves it and the files follow, once per reply and only if it is
  recent. The commit gets the ring too. With the system's setting for less motion nothing moves.

## Decisions

- A commit takes two taps, not one: the message and the branch are seen before anything is written.
- A phone that may only look, and a thread in a separate copy, get no commit button.
