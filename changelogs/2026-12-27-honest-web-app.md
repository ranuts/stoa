# An honest web app and download page

## What Was Missing

- The web app offered models that no longer exist, and cut long answers off without a word.
- Two tabs overwrote each other's conversations, and old ones disappeared silently.
- The download page linked to a private repository.
- A missing Android key stopped the desktop release.

## What Changed

- **Current models, and a field for any model name.**
- **Tabs merge their conversations message by message**, deleting has an undo, and a full storage is announced.
- **A cut-off answer says so** and can be continued, also after the page was closed while it was being written.
- **The page says that downloads are not public yet.** `DOWNLOADS_PUBLIC` in `site/src/content.ts` opens it.
- **Fonts load when they are needed**: the stylesheet went from 448 KB to 21 KB.
- **A release without the Android key leaves out the APK only.** `docs/publish-app-updates.md` lists the secrets.
- The site is type-checked in CI. The Homebrew cask and duplicate script options are removed.

## Verification

- `nsh check`, `nsh test`, the gateway end-to-end script on Bun and Node, `scripts/verify-quality.ts` and `nsh build` pass. The site's type check, tests and build pass. The workflow was not run on GitHub.
