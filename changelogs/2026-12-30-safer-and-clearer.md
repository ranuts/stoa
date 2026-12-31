# Nothing lost by one press, local models that work, and clearer screens

## Nothing lost, nothing done twice

- `/clear` can be undone for eight seconds. A conversation that is not loaded yet is not cleared, and one that is being answered is cleared after the reply.
- Undo also brings back what was deleted or cleared just before.
- "Delete older than 30 days" says how many conversations it deletes, and can be undone.
- Return in the model menu does nothing until something is typed; it used to switch to the first local model.
- Actions of connected services have a full minute. Without an answer the model is told that the action may still have been carried out, and to check before repeating it. An action that the service reports as failed is shown as failed.
- A local service that stopped is started again on its next use, or shown as failed with the reason.
- A list of services (`mcp.json`) that cannot be read is kept as `mcp.json.bak` instead of being lost. Stoa says so, and also when saving fails.
- A cloud service that never begins to answer is given up after four minutes, so that another one can take over.
- Work that Claude Code or Codex declined or left unfinished is no longer shown as complete. A scheduled task that the model declined is not sent again by itself.
- Scheduled tasks run again after the computer's clock was wrong for a while.

## Local models

- Gemma4-E4B, Ministral-3-14B and Gemma4-26B can be downloaded again. Devstral is replaced by Devstral 2. `bun run check:models` checks every file of the catalog.
- Models are downloaded with the file they need to look at images; earlier downloads get a button for it. When no model can see a picture, Stoa says so before sending. When a service takes fewer pictures than the conversation has, the older ones are left out.
- Failed downloads, model starts, voice set-up and recordings say what went wrong and what to do next. Free disk space is checked before a download.
- The model list says in words whether a model fits the computer. Sizes now include the image file. No model of the catalog fits a computer with 8 GB.
- Voice input uses a cloud service only if it offers speech recognition.

## Screens

- Search on the phone starts with recent conversations, uses the height above the keyboard, shows whether web search is on, and can be read row by row by a screen reader.
- Search no longer freezes when many saved conversations match (10.0 s to 0.7 s with 1000 matches).
- Small text and coloured buttons reach a contrast of 4.5:1, with a slightly deeper blue in the light theme. A test keeps the theme's pairs there.
- With large system text, the title bar, choices in settings, the sidebar and the result card grow or wrap instead of being cut off.
- In settings, whole rows toggle, buttons on the phone are finger-sized, and confirmations ask a clear question for five seconds.
- Slash commands, conversation lengths and folder names use plain words.
