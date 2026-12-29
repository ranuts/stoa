# Open only the credential file a command names

**Date:** 2026-12-29

## Problem

- Naming any credential file, even the `.env` of the workspace, gave the approved command every saved login. In
  `cat .env && npm install` the install scripts could read `~/.ssh`, `~/.aws` and saved passwords.
- `cat .e""nv`, `cat .{env,x}` and `r''m -rf dist` were judged by their spelling, so Auto mode did not ask.

## Change

- An approved command can read the hidden files it names and no others. A pattern such as `~/.ssh/*.pub` opens the
  folder it looks in. A `.env` in the workspace was never hidden and opens nothing.
- A link to a credential file opens nothing: the approval showed the name of the link.
- Commands that sign in themselves, such as `git push`, `ssh` and now `ssh-add`, still get all logins.
- Quotes inside a word, `$'\x2e'`, continued lines and braces are resolved before a command is judged. A command
  whose braces make too many words asks.
- The text of `bash -c "…"` is read with its escaped quotes, and an apostrophe in a comment no longer hides
  the lines after it. `grep --regexp=… .env` and `cat "server key.pem"` ask as well.
- A pattern of many `*` no longer keeps the check busy for minutes.

## Limits

- A name put together from variables or by a script is not recognised. The sandbox still hides the logins in the
  home folder from it, but not a `.env` in the workspace.
- A credential file named from another folder (`cd ~ && cat .ssh/config`) or inside a script's text stays hidden;
  written as `~/.ssh/config` it opens.
- A program that needs a login which the command does not name, such as `aws` or `npm publish`, has to be run with
  `outsideSandbox`, as before.

## Verification

- `tool-safety.test.ts` covers the files opened, the spellings, and everyday commands that must not ask.
- In a real NSH app on macOS, a command that names one file in `~/.ssh` could read it, while a script it started
  could not read the others.
