# Claude Code shown as signed out on macOS

## Problem

A signed-in Claude Code CLI was missing from the model menu. NSH gives a child process only a few
environment variables, and `USER` is not one of them. Without `USER`, `claude auth status` cannot find
its login in the macOS keychain and answers `loggedIn: false`, so Stoa hid the CLI.

## Fix

- `userProgramEnv()` in `apps/stoa/src/platform.ts` returns `PATH` and `USER` for programs the user
  installed. The name comes from `id -un`; if that fails, the program starts without `USER` as before.
- CLI probes, CLI chat turns (`cli-backend.ts`) and ACP clients (`acp-client.ts`) start with it.
- `capabilities.process.env` was not used: an OTA package gets at most the installed app's
  capabilities, so apps already installed would not have been fixed.

Windows is unchanged.
