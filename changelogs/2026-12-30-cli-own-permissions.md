# CLI permissions belong to the CLI

## Why

Stoa put its own three permission modes on top of those of Claude Code, Codex and Antigravity CLI, and
translated between them. The result was hard to follow, and with some CLI settings a limit chosen in Stoa
did not hold.

## The rule

Whoever does the work uses its own permissions.

- **CLI models** run in the mode their user configured in the program. Another of the program's own modes can
  be picked in the chat, separately for each CLI. What the program asks goes to the user; Stoa no longer
  answers for them, and no longer adds limits.
- **API and local models** go by Stoa's Ask, Auto and Read.

## Changes

- Removed: the "Permissions of Claude Code and other CLIs" setting, the mapping between modes, and the
  automatic approval of harmless CLI steps in Auto.
- The modes to pick from are those the program reports (ACP `availableModes`); until it has, a short built-in
  list is shown. A picked mode the program refuses stops the turn instead of running in another one.
- A limit set in 0.1.5 or earlier is kept: Read becomes the CLI's plan mode, Ask chosen for a CLI its default
  mode.
- In Read, no work moves from an API or local model to a CLI by itself or from the phone, as a CLI could change
  files.
- Without ACP, `agy` runs a picked `default` as `plan`: its pipe has no such mode and would run in Auto.
- The phone shows the CLI's mode and says that it is changed on the computer.
- Gemini CLI, which is no longer maintained, is replaced by Antigravity CLI (`agy`). A saved choice moves over.
- A prompt the phone sends again is not run twice when the gateway restarted in between.

## Known limits

- Plan and default are the CLI's promise, not Stoa's: `agy` with `toolPermission: always-proceed` runs commands
  without asking even in plan mode.
- Closing the desktop app ends its gateway too, so a prompt sent again after the app restarted can run twice.
- Without its ACP adapter a CLI cannot ask, and skips what needs approval.

## Verification

- Stoa's own CLI code against agy 1.6.5 and Claude Code, one conversation each: own mode, `auto`, `default`
  refused, `default` allowed, own mode again. Questions and created files matched the mode each time.
- Codex was not installed, so its modes are only covered by unit tests.
