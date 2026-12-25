# 2026-12-25 · Unify Bun Runtime Resolver, Split ModelsTab Cards, 1-Tap Notification Test & Android Keystore Signing

## Highlights
- **Single-Source Bun Runtime Resolution**:
  - Removed 4 duplicate `resolveNodeBinary()` implementations across `src/gateway.ts`, `src/gmail.ts`, `src/openrouter-oauth.ts`, and `src/mcp-oauth.ts` (plus unused `fs/promises` imports), unifying all runtime subprocess lookups onto `resolveJsRuntimeBinary()` in `src/platform.ts`.
- **Modularize `ModelsTab.tsx` (-256 lines)**:
  - Extracted `src/components/settings/HfHubSearchCard.tsx` (HuggingFace GGUF Hub search + hardware fit preview) and `src/components/settings/CliBackendsCard.tsx` (official `claude` / `codex` / `gemini` CLI detection & 1-click connect) using 100% standard Tailwind design tokens.
- **1-Tap Notification Verification**:
  - Added a `Test` (`测试`) button in `NotificationCenterModal.tsx` (with localized `notifications.testBtn`, `notifications.testTitle`, `notifications.testBody`) so Desktop & Mobile users can verify native OS notification banners and badge sync in one tap.
- **Android Release Keystore Signing in CI**:
  - Updated `.github/workflows/build-all.yml` `package-android` job to automatically sign `Stoa-android.apk` with `--keystore` when `STOA_ANDROID_KEYSTORE_BASE64` / `STOA_ANDROID_KEYSTORE_PASS` / `STOA_ANDROID_KEY_ALIAS` secrets are set.

## Affected Files
- `src/gateway.ts`, `src/gmail.ts`, `src/openrouter-oauth.ts`, `src/mcp-oauth.ts`
- `src/components/settings/HfHubSearchCard.tsx` (new), `src/components/settings/CliBackendsCard.tsx` (new), `src/components/settings/ModelsTab.tsx`
- `src/components/NotificationCenterModal.tsx`, `locales/en.json`, `locales/zh-CN.json`
- `.github/workflows/build-all.yml`

## Verification
- `bun scripts/verify-quality.ts` — 10/10 mechanical checks passed
- `nsh check` — 0 TypeScript errors
- `nsh test` — all unit & integration tests passed
- `bun run test:e2e` — live localhost Gateway E2E passed
