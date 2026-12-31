# Reachable conversations, readable sheets and a model for 8 GB

## What changed

- **A request no longer closes off the rest of the app on a phone.** A question or approval that the page or the
  list of conversations has already shown is not raised again over what is opened next (sidebar, search, notifications,
  settings, sheets). One that arrives while a page, settings or a sheet is open is still raised. The sidebar and the
  search are left alone, as they mark the conversation that waits. The rule lives in `controllers/ask-cover.ts`; Back and
  Escape follow it, so neither answers a request that is not on screen.
- **Search says which conversation waits for you**, in the words the list uses.
- **A model for computers with 8 GB.** Gemma 4 E2B (`UD-Q4_K_XL`, trained for low precision) downloads 3.6 GB with its
  vision file and needs about 4.7 GB at 32K, 4.4 GB with less memory, of the 5.4 GB such a computer can spare. It is
  among the models listed first.
- **Automatic choice prefers a larger model to a small one** for chat and images while one that fits this computer is
  downloaded; otherwise the new model would have taken over every short question.
- **Screen readers reach what is inside sheets, menus and dialogs.** Containers that only stop a press from reaching the
  backdrop were read as one button that held everything. The backdrops of the sources and the notifications are now
  beside the sheet, not around it, and have a name.
- **Undo and Remove for screen readers.** The row of a changed file and the row of a notification are each one element,
  so the small button inside could not be reached. Both now offer it as an action of the row.

## Verification

- `src/ask-cover.test.ts`, `src/local-runtime.test.ts`, `bun run check:models`, `bun run verify:all`
- iPhone 16 Pro simulator with a waiting question: sidebar, search, notifications, changed files and the model sheet,
  and their accessibility trees

## Not verified

- The model was not downloaded or run; its size comes from the published files.
- No physical phone, and no VoiceOver session: the accessibility tree was read, not listened to.
