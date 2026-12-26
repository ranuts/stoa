# Web Workbench Hardening

## Highlights

- **Markdown no longer hangs the tab** on code fences such as `c#` or a bare `## `.
- **The relay mode is removed** from the web app; it never worked end to end. Saved relay tokens are deleted, and the READMEs describe the web app as cloud-only.
- **OpenRouter sign-in checks a one-time `state`** and refuses a code without its verifier.
- **Anthropic requests include images**, and errors sent mid-stream are shown with the partial answer.
- **API keys can be kept for the current tab session only.**
- **CSP, frame, sniffing and referrer headers** are set for every page.
- **`deploy` stops when the OTA manifest is missing**, which would have broken app updates.

## Verification

- `cd site && bun run test`: 28 tests pass; pages were checked in a browser with the new headers. Real provider calls and Cloudflare header handling were not exercised.
