# Risky Command Coverage

## Highlights

- Any number of `VAR=x` assignments and wrapper options may come before a destructive command.
- `'rm' -rf`, `! ! rm -rf`, `case … ) rm -rf` and `watch` or `parallel` in front of a command ask first.
- `timeout 60 python eval.py`, `cat shutdown.md` and similar no longer ask.
- Commands longer than 4,000 characters always ask, which also bounds the time spent checking.

## Verification

- `nsh test` covers these forms and hostile input. Of 17,496 generated commands, none that asked before the wrapper change stopped asking.
