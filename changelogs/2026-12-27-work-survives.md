# Keep replies, queues and CLI memory intact

## What Was Lost

- **A reply in progress is saved** while it is written and when the app quits, together with the messages still waiting.
- **A request is saved while its local model starts.**
- **A redo that fails keeps the earlier answer**, one version back.
- **Official CLIs are resumed only when they have seen every earlier message.** Otherwise the whole conversation is sent.
- **Redoing an older reply starts a branch**, so later messages are kept.
- **A long CLI run is no longer cut off after 15 minutes**; only silence ends it. It runs in the thread's folder.
- **Very long content asks first** before it goes to a cloud model.
- **Changes are shown line by line**, and a long one still shows what is added.
- **Choosing a model turns automatic choice off**, and each reply says which model wrote it and why.

## Verification

- `nsh check`, `nsh test`, `scripts/verify-quality.ts` and `nsh build` pass. A real CLI run and a forced crash were not exercised.
