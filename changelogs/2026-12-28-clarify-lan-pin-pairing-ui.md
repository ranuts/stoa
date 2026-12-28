# Clarify Direct LAN Pairing Card (Computer IP + 6-Digit Code)

- **Date**: 2026-12-28
- **Scope**: `apps/stoa/src/components/settings/NetworkTab.tsx`, `apps/stoa/locales/{en,zh-CN}.json`

## Summary

Replaced the ambiguous inline `6-Digit Pair Code · <IP>` label in Desktop **Settings → Phone & API** with an explicit **Direct LAN pairing (same Wi-Fi, no cloud)** card showing two separate click-to-copy rows (`Computer IP` and `6-Digit Pair Code`) that map 1-to-1 to the mobile pairing inputs.

## Verification

- `bun scripts/verify-quality.ts`
- `bun run check`
- `bun run test`
