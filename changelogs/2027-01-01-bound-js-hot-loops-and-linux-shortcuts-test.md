# 2027-01-01 — Bound Multi-MB JS Hot Loops & Fix Linux Shortcuts Test

## Root Cause
- On slower CPUs (e.g. GitHub Actions `ubuntu-24.04` x86_64 VMs and low-end mobile devices), three unbounded JS loops exceeded NSH's 2000 ms single-JS-call watchdog budget:
  - `shortContentHash()` in `apps/stoa/src/attachment-files.ts` iterated over every character of 9–12 MB base64 image strings.
  - `denseChars()` in `apps/stoa/src/harness/rag.ts` iterated over every character of multi-megabyte messages to compute a token density ratio.
  - `HIGH_RISK_SHELL_RE` in `apps/stoa/src/harness/hitl.ts` backtracked quadratically on `git\s[^;&|\n]*\bpush\b` when given repeated `(time git push x ` payloads, and ran twice when `visible === cmd`.
- `apps/stoa/src/shortcuts.test.ts` asserted macOS-only `"⌃Tab"` even when running on Linux hosts (where `detectPlatform()` renders `"Ctrl+Tab"`).

## Changes
- **`apps/stoa/src/attachment-files.ts`**: Bounded `shortContentHash()` for strings >64 KiB by hashing length, both 8 KiB edges, and ~32K stride-sampled interior characters.
- **`apps/stoa/src/harness/rag.ts`**: Bounded `denseChars()` for strings >64 KiB with ~32K uniform stride samples scaled to full length.
- **`apps/stoa/src/harness/hitl.ts`**: Replaced `git\s${ARGS}\b` with strict `GIT_PREFIX` (`git(?:\s+(?:-[Cc]\s+\S+|-\S+))*\s+`) and skipped redundant `isHighRiskCommand(visible)` when `visible === cmd`.
- **`apps/stoa/src/shortcuts.test.ts`**: Matched the platform-appropriate tab shortcut label (`⌃Tab` on macOS, `Ctrl+Tab` on Linux/Windows).

## Verification
- Confirmed `bun run verify:all` (12/12 checks, 915/915 app tests) passes cleanly locally and on `ubuntu-24.04` CI.
