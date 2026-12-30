# Several conversations answered at the same time

- Up to three conversations are answered at once; more wait in a queue. Within one conversation it is still one request after another, and a local model still answers one at a time.
- When two conversations work in the same git project, the second one works in a separate copy of it, which includes what is not committed yet. A bar above the composer then offers to merge the changes into the project, where they stay uncommitted, or to discard them.
- When both sides changed the same lines, nothing is merged at first. The bar lists the files, and the conversation can be asked to resolve them.
- Files that cannot hold both versions, such as pictures, are named: merging again takes the version of the conversation.
- What git ignores, such as `node_modules` and `.env`, is not in a copy. When a conversation makes such files there, the copy stays until the user discards it.
- In a folder without git, or in a project that contains other git projects, the second conversation waits until the first is done. So does a scheduled run, because nobody may be there to merge what it did.
- Stopping, approvals and questions belong to their own conversation. A hint shows when another one is waiting for you.
- Scheduled tasks no longer wait until every conversation is done.
- A paired phone shows every conversation that is running or waiting.
- Each conversation with an AI program gets its own running instance of it.
