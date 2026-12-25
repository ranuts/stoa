# Redesign Desktop Network & Sync Tab into Clean 2-Card Progressive Disclosure IA

**Date**: 2026-12-25  
**Scope**: `polish(settings)`

## Highlights

- Eliminated 4-layer nested boxes and 5 competing buttons in `src/components/settings/NetworkTab.tsx`.
- **Card 1 (Mobile Companion)**: Plain-language **"Allow Phone Connection"** header + flat, airy QR pairing layout with live Wi-Fi/5G status dot and a single quiet **Copy Pair Link** button, plus the optional 5G Relay row below a hairline divider.
- **Card 2 (Developer Local API)**: Folded by default behind a single clean disclosure row (**Use with Claude Code, Cursor & SDKs**), revealing 3 tidy key-value copy rows (`Claude Code CLI`, `OpenAI Base URL`, `API Token`) only when expanded.

## Verification

- `bun scripts/verify-quality.ts`, `nsh check`, `nsh test` (`77/77` tests), `bash scripts/package-macos.sh` — all pass
