# Safer Tool Execution

## Highlights

- **Destructive shell commands need a confirmation in every mode, including Auto**: `rm -r`, `git reset --hard`, `git push --force`, `find -delete` and similar are recognised behind `bash -c`, `xargs`, `env` and `$(…)`.
- **A session grant for a shell command covers only that exact command.**
- **Linux runs shell commands in bubblewrap when available.** Without an OS sandbox (Windows, or Linux without bwrap) every shell command asks first.
- **Stop ends running tools** and their processes.
- **`edit_file`** inserts `$&` and `$$` literally and refuses an ambiguous `old_str`. Writes are atomic.
- **Glob matching** follows path segments (`**/*.ts` matches `a.ts`), and searches say when they were cut short.
- **Undo** never deletes a file it could not back up and keeps edits made afterwards.

## Verification

- `src/tool-safety.test.ts` covers each rule. bubblewrap arguments are unit-tested only; they were not run on a Linux host.
