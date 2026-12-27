# A phone link that holds

## What Was Missing

- Threads over 2 MB stopped updating on the phone while it said connected.
- A sleeping computer looked online, and a phone that was reopened did not notice a dead link.
- Every paired phone could see and control the computer's screen.
- The gateway was a string of 1,900 lines that nothing type-checked.

## What Changed

- **What the desktop sends always fits.** The thread open on the phone comes first; others are shortened, which they say, and load when opened. The phone keeps what it already has and says how many older messages are only on the computer. The relay answers when something is too large.
- **A computer silent for 75 seconds is offline**, and a reopened phone checks its link at once. A slow link is given time, and the old one is kept until the new one answers.
- **A new setting lets phones see and control the screen. It is off.** Clicks and typing are refused in read-only mode.
- **A wrong clock is named as the reason** when a phone's messages are refused.
- **The gateway is typed source in `gateway/`**, built into one script by `bun gateway/build.ts`.
- Mermaid is pinned to one version with a hash.
- Removed: everything that served older versions of the desktop, the phone and the relay.

## Verification

- `nsh check`, `nsh test`, the gateway end-to-end script on Bun and Node, `scripts/verify-quality.ts` and `nsh build` pass. A real phone, the deployed relay and a real screen were not exercised.

## Release Notes

- Deploy the relay, then update the desktop, then the phone. Phones have to be paired again.
