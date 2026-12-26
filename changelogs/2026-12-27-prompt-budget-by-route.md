# Prompt Length by Route

## Highlights

- Auto-route picks the model before a long prompt is shortened, so a prompt sent to the cloud is no longer cut to the local model's size.
- Digits and punctuation count as one token each, so large tables fit the local context.
- When the model still reports an overflow, the new prompt itself is shortened and sent again, also as the first message of a thread.
- Memory use on Windows is read from the engine, not from the PowerShell process that starts it.

## Verification

- `nsh test` covers the budget for numeric text. The overflow retry and the Windows figure were not run against a real engine.
