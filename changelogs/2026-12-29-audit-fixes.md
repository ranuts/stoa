# Fixes from a full audit

## Shell commands and approvals

- **The macOS sandbox was never used.** It was detected with `fs.exists("/usr/bin/sandbox-exec")`, which NSH
  refuses outside the granted folders. Every command asked for approval and then ran unconfined. Stoa now
  starts the program once to find out. In Auto mode, ordinary commands therefore run confined without asking.
- The sandbox blocks opening apps and Apple events, because an app opened by a script runs outside it. It also
  blocks moving a folder that contains credentials. On Linux the session bus is hidden for the same reason.
- It also blocks what would let a command act outside it, now or later: changing preferences, signalling other
  programs, local sockets (Docker, ssh-agent, tmux), saved passwords, git hooks and git config, shell startup
  files and login items.
- Writing a file that git, a shell or the login obeys later (`.git/config`, `.zshrc`) asks first.
- A remote branch checked out by a confined command does not record what it tracks.
- `run_shell` has a new argument, `outsideSandbox`, for commands that must change something else, such as
  `brew install`, `git init` or `git config`. It asks every time.
- `docker`, `security`, `open`, `git push`/`pull`/`fetch`/`clone`, `gh`, `ssh`, uploads and patterns such as `.env*` ask first. Once
  approved, the command gets only the access it openly needs.
- Limits: a confined command can use the network and read most files, so a script can still send files that are
  not known to hold credentials. It can also change what the user runs later in the workspace, such as
  `package.json` scripts or a nested repository with its own git config. On Linux the Docker socket is not hidden from scripts.
- Package managers use a cache in the temp folder, as a confined command cannot write to the home folder.
- An approval shows what the tool will do, not what extra arguments suggest, and counts `replace_all` matches.
- Credential paths are recognised in every spelling a case-insensitive disk accepts.
- A file that is not UTF-8 is shown as replaced, not created, and undo restores its bytes.
- Secret masking covers env-file lines however short the value, and leaves code such as `process.env.API_KEY` alone.
- A scheduled run whose local model does not start is tried again.

## Gateway

- Parameters a model declines (`max_tokens`, `temperature`) are left out and remembered, but only when it says
  they are not supported; none are made up.
- Reasoning data that DeepSeek, Gemini and OpenRouter need back survives tool turns. Tool
  call ids are kept, or replaced where they could be mixed up or the provider (Mistral) would refuse them.
- A stream that is cut off is an error; parallel tool calls without an index stay apart.
- `/v1/messages/count_tokens` counts instead of generating; unknown `/v1/messages/*` paths are 404.
- `stoa/auto`, or no model at all, uses the local model when Anthropic is the only cloud provider.
- A wrong saved Mac password is sent once until it is saved again, and does not stop viewing or control while the
  Mac is unlocked. With a saved password, input is refused when it is unknown whether the Mac is locked.
- Input that was waiting when screen access became read-only is dropped.

## App

- An engine installed with Homebrew starts.
- The key of an earlier provider is no longer sent to an endpoint without a key after a restart. If a custom
  endpoint's key was stored only in the old shared entry, it has to be entered again.
- An API key removed while a local model is in use stays removed after a restart.
- An engine that Stoa downloaded is started even if it is slow to answer the first time.
- A failed keychain read at launch keeps the cloud route and is tried again.
- Screen Sharing and Gmail logins with non-ASCII characters can be read after a restart.
- Signing in to or out of a CLI shows in the model menu without a restart.
- stdio MCP servers get `USER`.
- `nsh.json` has build 24, above the live update.

## Checks

- New regression tests for each area; CI now runs the gateway's unit tests.
- `smoke-live` starts CLIs with the environment the app gives them.
- The sandbox was run in a real NSH app on macOS: writes outside the workspace, a scripted
  `open`, preferences, another program's socket, a saved password and git hooks were blocked; an approved `open`, `npm install`, `bun install` and `git ls-remote` worked.
- Not tested: Linux and Windows, a locked Mac, a real Homebrew llama-server, and real cloud providers.
