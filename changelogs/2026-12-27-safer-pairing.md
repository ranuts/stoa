# Pair without sending keys, and really end an old pairing

## What Changed

- **The 6-digit code no longer fetches the keys in the clear.** The phone and the computer agree on a one-time key with the code, and the pairing is sent encrypted. A code works for one phone, changes every 10 minutes, and guesses are limited: 30 per code, and after 300 wrong ones the code stays off until phone access is turned on again.
- **A pairing link asks first**, whoever opened it, and never replaces another computer that only has the same name. Several links are asked about one after another.
- **Resetting a pairing closes the old relay room.** Phones in it are disconnected and nobody can join it again.
- **The computer has its own relay credential**, which is not part of a pairing link, so a phone cannot pose as the computer. New rooms are named after it, so nobody can claim one first.
- **A phone that went away gets notifications again**: one that has been silent for 40 seconds no longer counts as present.
- **A question answered within seconds no longer raises a late notification.**
- **The settings say how the relay is doing** and why it does not connect, on both sides.
- **A keychain that cannot be read is no reason to make new keys.** Phones are paused with an explanation and let in again by themselves once it can be read, and programs on the computer keep their gateway.
- **A model file is fetched from one fixed revision and checked** by size and checksum before it is used. If the site does not answer or refuses, nothing is downloaded; a file without a published checksum is taken as it is.
- **A command from before the computer's bridge restarted is refused** and sent again by the phone.
- **A release tag without the Android signing key fails** instead of publishing a debug build.
- **The phone's first screen has one main button**, and the connection page starts with scanning.

## Order of Release

Relay first, then the computer, then the phone. The 6-digit code needs the new version on both sides. A relay room used by a new desktop refuses an older one, so going back means pairing again.

## Limits

- The 6-digit code is not a PAKE: someone who can alter the local network's traffic could still guess it offline before it changes. The pairing page and `relay/README.md` say to use it on a trusted network only; scanning does not have this limit.
- All phones share one credential, so removing one means pairing the others again.

## Verification

- `nsh check`, `nsh test`, `nsh build`, `scripts/verify-quality.ts`, `scripts/test-gateway-e2e.ts` and the relay's type check pass.
- Not exercised: a deployed relay, a real phone, a real keychain migration, Windows, Linux and the download of a whole model.
