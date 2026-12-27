# Send a phone only the threads it opens

## Phone Sync

- **The computer sends every recent title, and messages only for the threads that are open, running or read on a phone.** Long reasoning and tool arguments are shortened.
- **An unchanged state is not sent again** on Wi-Fi: the phone names the version it has in `X-Stoa-State`.
- **What a phone already read stays on screen** until the thread changes.
- **A phone setting goes back** when the computer did not accept it.
- Older versions on either side keep working. The unused `new_session` command and two unused state fields are gone.

## Verification

- `nsh check`, `nsh test`, `scripts/verify-quality.ts` and `nsh build` pass. `scripts/test-gateway-e2e.ts` covers the version check. No real phone was used.
