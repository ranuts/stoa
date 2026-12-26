# Risky Commands Behind Wrappers

## Highlights

- Commands behind `xargs -n 1`, `timeout 5`, `nice`, `env -u`, `if`, `!` or a leading backslash are recognised, so `rm -rf` and similar still ask first.

## Verification

- `nsh test` covers each wrapper, harmless commands and a long input that must stay fast.
