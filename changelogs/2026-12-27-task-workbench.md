# A trial desktop interface that shows one item at a time

Settings → General → "Try the new interface" (desktop only, off by default; the old interface stays).

- The sidebar groups threads by state: waiting for you, working, queued, done, scheduled.
- An item page shows the request as its title, the steps while it runs, then the answer and the changed files with their changes inline.
- Approvals and questions sit right above the composer instead of in a dialog. While settings are open they still appear as a dialog, so nothing waits unseen.
- The composer keeps the folder, how it runs (automatic or a chosen model) and the extras in one row.

The approval gate, sandbox and permission rules are unchanged.

## Verification

- Key-press tests ran against a seeded copy of the app on macOS in headless mode, light and dark.
- Windows and Linux were not run.
