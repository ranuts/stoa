# 2027-01-01 — Holistic Wave 2: Bug Fixes, Startup/Reactivity Perf, Cross-Platform Parity & Hardening

## Summary
Resolved remaining P0/P1 findings across bug fixes, startup & rendering performance, cross-platform Windows/Linux/Mobile parity, site/Web Workbench hardening, Relay DoS bounds, and modularity refactoring.

## Highlights
- **P0 Bugs & Storage Leaks**:
  - Fixed mobile voice dictation double-prepending `mobileSpeechPrefix` on language switch/commit and cross-thread draft leakage in `voice-controller.ts`.
  - Fixed `ChangesTab` undo to revert all writes for a file in reverse order rather than only the last `toolCallId`.
  - Fixed `storage-maintenance.ts` to inspect, clear, and age-evict `${dataDir}/artifacts-preview/`, `${dataDir}/tmp/`, stale `undo/` backups, and `${dataDir}/backups/*.incomplete`.
  - Moved bounded `estimateTokens` / `denseChars` (64 KiB stride-sampling cap) into `@stoa/inference` and shared it between `apps/stoa/src/harness/rag.ts` and `apps/gateway/src/token-count.ts`.
- **Security & OTA Hardening**:
  - Hardened Linux `bwrap` (`--new-session`, `--tmpfs /tmp`, `--unshare-ipc`, `--unshare-uts`, plus `.git/commondir`, `.git/config.worktree`, `.codex/hooks.json`).
  - Split `.github/workflows/publish-ota.yml` into a secret-less `verify` job and an isolated `publish` job (`--skip-verify`), and added Ed25519 signature verification of live `latest.json.sig` in `scripts/publish-ota.ts`.
  - Locked `ArtifactPreview` HTML/SVG previews to zero external CDN hosts while preserving exact SRI-pinned Mermaid loading.
  - Added per-room `MAX_MOBILE_SOCKETS` (8) eviction and per-socket message rate limiting (`rate_limited`) in `apps/relay/src/index.ts`.
  - Made forced companion credential rotation fail-closed by clearing the previous keychain slot if saving new credentials fails.
- **Startup, Reactivity & Disk I/O**:
  - Skipped keychain lookups for keyless CLI/local-gateway providers (`cloud-keys.ts`) and added `fs.exists` pre-check on Windows DPAPI reads (`keychain.ts`).
  - Reduced eager boot hydration from 12 threads to 3 (`EAGER_BOOT_THREADS`), decoupled `drafts.json` persistence (`saveDraftsOnly`), switched `appendTurnTrace` to `fs.appendFile` fast path, and short-circuited desktop `TurnView` streaming subscriptions + `computed()` memoization.
- **Cross-Platform Parity & Web Workbench**:
  - Enabled Windows Git work-copies and Commit/PR via PowerShell env wrapper (`work-copy.ts`, `commit.ts`, `@stoa/core/work-copy`), preserved specific `assessToolRisk` reasons on unconfined shells (`tool-loop.ts`), added PowerShell high-risk rules and preserved Windows drive letters (`C:/...`) in shell credential path splitting (`hitl.ts`), and normalized Windows `\\?\`/`\\.\`/NTFS `::$DATA` paths (`sandbox.ts`).
  - Gated remote screen controls on macOS / host `screenCapture` capability, added `RemoteScreenModal` reconnecting indicator and `⌃C` quick key, enabled `nsh-extra` native `Speech` fallback on desktop, probed Windows `vulkan-1.dll` before choosing Vulkan, marked Linux `ffmpeg` cleanly unavailable, added Windows user PATH bins, and wired mobile `stoa://ask` & `stoa://new`.
  - Removed unused 21.8 KB `ranui/style` from `apps/site`, aligned `/download` SSR language with JSON-LD, added HSTS/Permissions-Policy & static cache headers, removed stale untracked `apps/site/public/ota/`, and added Web Workbench Thinking toggle + per-provider model memory + platform `MOD_KEY`.
- **Refactors & Tests**:
  - Extracted `apps/stoa/src/harness/write-backups.ts` from `hitl.ts` (~350 lines) and deduplicated `sha256Hex` into `@stoa/core/protocol`.
  - Added regression tests across `audit-wave2-fixes.test.ts`, `apps/relay/index.test.ts`, `packages/inference/src/inference.spec.ts`, and `apps/site/src/web-providers.spec.ts`.

## Verification
- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`.
- Verified `bun run verify:all` (all 12 checks passing) and `(cd apps/site && bun run build)`.
