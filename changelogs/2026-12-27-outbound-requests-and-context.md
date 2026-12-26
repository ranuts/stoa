# Outbound Requests and Long Prompts

## Highlights

- **Long prompts keep their beginning and end** and are only shortened when they exceed the model context, with a note where text was left out. Before, anything over a small fixed size was cut to excerpts.
- **Web page reads cannot reach local services**: private addresses, internal names and redirects to them are blocked, and size and time are limited. A public name that resolves to a private address is not detected, because NSH has no DNS lookup.
- **Provider URLs with their own version path** (such as `/v4`) work for chat, model lists and embeddings, and `reasoning` output is shown.
- **MCP servers started by Stoa stop with it**, including those that fail to connect.

## Verification

- `src/outbound-requests.test.ts` covers URLs, redirects, limits and prompt shortening.
- No live provider was called.
