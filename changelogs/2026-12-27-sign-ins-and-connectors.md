# Sign-ins and connectors that start

## What Was Missing

- Browser sign-ins and the online voice could not start with Bun or Node from most installs.
- Without Bun or Node, phone access and sign-ins failed with a technical message.
- MCP servers added as a command never connected, and MCP sign-ins had to be repeated.
- Updates were looked for only at launch, and restarting for one cut off a running reply.

## What Changed

- **All helpers start in one way**, and a missing Bun can be installed in Settings, checked by size and hash.
- **MCP servers added as a command connect**, with variables that are kept in the keychain. Servers with sessions work, and a connector says how many tools were left out.
- **MCP sign-ins renew themselves**, and cleared credentials stay cleared. A locked keychain is named as the reason.
- **Restarting for an update during a reply asks first**, also from the new Restart buttons.
- On Windows, a command with characters that its shell would interpret is refused.
- Removed: the app's own web version, which was never released, and the desktop switcher without an entry.

## Verification

- `nsh check`, `nsh test`, the gateway end-to-end script on Bun and Node, `scripts/verify-quality.ts` and `nsh build` pass. Real accounts, a real download of Bun and Windows were not exercised.
