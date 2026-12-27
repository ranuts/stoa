# Undo a deletion, search every thread, start with what is there

## What Changed

- **A deleted thread can be brought back** for eight seconds, from the notice. Its file is removed only after that, or when the app quits. The delete shortcut takes one press instead of two.
- **Search reads threads that are only on disk**, so text in an old thread is found without opening it first.
- **The first screen offers a signed-in Claude, Codex or Gemini subscription** when no local model is there.
- **A missing engine is installed before a model is downloaded**, and the first model starts when it is ready.
- **Starting a model in the settings turns automatic choice off**, and ✨ shows only where a model is really chosen automatically.
- **Buttons on a phone are at least 44 points**, and a long file name no longer pushes its remove button off the screen.
- **Memory use is measured every 5 seconds only while the settings are open** (30 on Windows), otherwise once a minute.
- **The site lists only files the release has.** Its Homebrew command named a tap that does not exist, so it is gone.
- **Plainer wording** in the model settings, and no second list of subscriptions there. Unused code is removed.

## Verification

- `nsh check`, `nsh test`, `scripts/verify-quality.ts` and the site's tests pass. New tests run a whole turn against a fake model and read it back from disk, also in the middle of an answer.
- Screens were checked as rendered on the web target. Installing an engine and using a real subscription were not exercised.
