# Remote Command Receipts

## Highlights

- The desktop confirms each command sent through the relay. The phone reports an error when the desktop is offline, refuses the command or does not answer, instead of showing it as sent.
- A phone that connects through the relay always gets the current state, and updates arrive in order.
- The relay accepts the longest prompt the desktop takes.
- Pairing-code guesses are counted before they are checked, so guesses sent at once share one limit. A code locks after 30 wrong attempts.
- Starting, stopping and renewing the gateway run one at a time. Removing a phone always renews the pairing, and Stoa says so when the new pairing could not be saved.
- Unpairing clears the desktop's running reply and approval from the phone, and removes desktop threads that earlier versions had saved on it.
- A relay needs Bun, or Node.js 22 or newer, on the desktop. Older runtimes now fail with a message instead of ignoring the phone.
- API key labels no longer claim the system keychain on phones.

## Upgrade note

Update the desktop, the phone and a self-hosted relay together.

## Verification

- `bun run test:e2e` covers simultaneous guesses. The relay tests cover undelivered commands and partial states.
- A real gateway, an in-memory relay and the phone client ran together: commands were confirmed and the relay saw no plain text.
- Not run on a deployed relay or a real phone.
