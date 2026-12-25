# 2026-12-25 · Migrate Project Tooling to Bun/TS & Eliminate Hardcoded UI Strings

## Highlights
- **100% Bun + TypeScript Tooling (Zero Node / Zero JS)**:
  - Replaced `scripts/verify-quality.mjs` with strongly-typed `scripts/verify-quality.ts` (`#!/usr/bin/env bun`), adding a new mechanical gate that enforces **zero `.js` / `.mjs` / `.cjs` files** across project source and scripts.
  - Replaced `package-lock.json` with `bun.lock` and added standard `bun run` scripts (`verify`, `check`, `test`, `build`, `dev`) in `package.json`.
  - Migrated `.github/workflows/build-all.yml` from `actions/setup-node@v4` + `npm ci` + `node` to `oven-sh/setup-bun@v2` + `bun install --frozen-lockfile` + `bun scripts/verify-quality.ts`.
  - Updated `AGENTS.md`, `README.md`, `README.zh-CN.md`, and `relay/README.md` to use `bun` / `bunx`.
- **Hardcoded UI String Cleanup (`locales/en.json` & `locales/zh-CN.json`)**:
  - Extracted 33 inline bilingual ternaries (`locale() === "zh" ? ... : ...`) and hardcoded English UI literals (`PRIMARY`, `Model A/B`, `Notifications`, relay/gateway/approval toasts, QR pairing copy, palette hints, compare hints, auto-route labels) into `locales/en.json` and `locales/zh-CN.json` (now 628 matched keys).
- **Runtime Bun-First Resolution**:
  - Added `bun` binaries to `nsh.json` allowlist and updated `src/platform.ts`, `src/gateway.ts`, `src/gmail.ts`, `src/openrouter-oauth.ts`, and `src/mcp-oauth.ts` to prefer `bun` for local Gateway and OAuth helpers (falling back to `node` only if Bun is absent).
- **Notification Center Linear/Apple HIG Redesign & Signal Filtering**:
  - Purged legacy low-signal `category: "system"` clipboard/toast notices on hydration, widened duplicate suppression to 15s, and added single-item `dismissNotification(id)`.
  - Redesigned `NotificationCenterModal.tsx` with Bell-aligned popover anchor (`pt-[52px] pr-3.5`), crisp underline tab bar with live counts, edge-to-edge hairline-divided rows, fixed-width unread indicator rail, dynamic single-line vs multi-line vertical alignment (`items-center` / `items-start`), circular semantic badges, and per-item `×` dismiss.

## Affected Files
- `scripts/verify-quality.ts` (new, replaces `scripts/verify-quality.mjs`)
- `bun.lock` (new, replaces `package-lock.json`)
- `package.json`, `.github/workflows/build-all.yml`, `AGENTS.md`, `README.md`, `README.zh-CN.md`, `relay/README.md`
- `locales/en.json`, `locales/zh-CN.json`, `src/i18n.ts`
- `src/components/TopBar.tsx`, `src/components/Composer.tsx`, `src/components/CommandPalette.tsx`, `src/components/CompareModal.tsx`, `src/components/NotificationCenterModal.tsx`, `src/QuickAsk.tsx`
- `src/components/settings/PrivacyTab.tsx`, `src/components/settings/ConnectorsTab.tsx`, `src/components/settings/AdvancedTab.tsx`, `src/components/settings/ModelsTab.tsx`
- `src/controllers/engine-actions.ts`, `src/controllers/lifecycle-controller.ts`, `src/controllers/modal-queues.ts`, `src/controllers/turn-controller.ts`

## Verification
- `bun scripts/verify-quality.ts` — passed (626 locale keys parity, zero type escapes, zero `.js/.mjs/.cjs` files)
- `nsh check` — 0 TypeScript errors
- `nsh test` — 60/60 tests passing
