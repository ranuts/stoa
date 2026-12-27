# Open changes and pages on a phone and on the web

## What Was Missing

- The buttons "files changed" and "preview" under a reply did nothing on a phone or on the web: they opened a panel that only the desktop has.
- A paired phone was never told which files a reply changed or what it made.

## What Changed

- **A reply's changes open in a sheet**, file by file, for reading only. A link to a changed file opens that file; any other file says it cannot be opened there.
- **Pages and drawings open in the same sheet**, as a preview or as code, and can be copied. An HTML, SVG or Mermaid code block has a preview button on every platform.
- **A paired phone gets the names with the thread and the content when it opens it**, through a new `load_work` command. The computer makes the diff, since only it knows what a file held before. It forgets that when it restarts, and a rewritten file then shows as new, as it does on the desktop.
- **At most two replies are sent in full, 80,000 characters each, for ten seconds.** The phone keeps what it received. A longer change is cut at a line end and says so; a longer page is not sent and says to open it on the computer.
- **Loading, a computer that is not connected and a failed request each say so**, and a failed one can be tried again.
- **`nsh.json` grants web views without any host.** A preview had no grant before, so it stayed empty on the desktop too. In the installed app a preview cannot open other sites in its place; on the web it runs in a sandboxed frame apart from the app.

## Release Notes

- The new web view grant needs a newly installed app; an over-the-air update cannot add it. Until then a preview shows its code.
- Both sides need this version: an older computer does not send the names, so an updated phone shows no buttons for its replies.

## Verification

- `nsh check`, `nsh test`, the gateway end-to-end script, `scripts/verify-quality.ts` and `nsh build` pass. A real phone, the live relay and a preview drawn by a phone's own web view were not exercised.
