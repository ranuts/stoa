# Verified Releases and Installer

## Highlights

- Releases include `SHA256SUMS`. The macOS installer checks the DMG against the published SHA-256 and restores the previous app when the swap fails. The Homebrew cask pins its SHA-256.
- Over-the-air updates are signed only from a clean `main` that equals `origin/main`, with matching versions and passing checks.
- Packaging on Windows stops when a check fails, and the Linux archive holds one `Stoa` folder.

## Verification

- Installer swaps, checksum failures and signing refusals ran in throwaway directories with stub tools.
- Windows and Linux packaging, a real DMG install and real signing were not run.
