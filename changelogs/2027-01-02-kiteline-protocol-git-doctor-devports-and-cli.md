# 2027-01-02 — Protocol Idempotency, Git Atomic `indexToken`, Environment Doctor, Isolated Dev Ports & `stoa` CLI

## Highlights

- **Universal remote write idempotency & monotonic state-version guard**:
  - Extended `requestId` deduplication in `apps/gateway/src/commands.ts`, `apps/stoa/src/gateway.ts`, `apps/stoa/src/remote-client.ts`, and `apps/stoa/src/controllers/remote-command-handler.ts` to cover all mutating remote actions (`prompt`, `approval`, `answer`, `commit_work`, `undo_work`, `merge_copy`, `discard_copy`).
  - Added pure `parseStateVersion()` / `isNewerStateVersion()` in `packages/core/src/protocol/state-version.ts` and wired it into `apps/stoa/src/controllers/phone-sync.ts` so delayed LAN snapshots within the same gateway `epoch` never roll back newer UI state.
- **Control-vs-Data Relay backpressure isolation**:
  - Guarded non-forced screen frame pushes in `apps/gateway/src/relay.ts` against `ws.bufferedAmount > 256 KiB`, dropping stale frames and backing off capture cadence under congestion so control-plane messages (`state`, `ack`, `pong`, approvals) remain responsive.
- **Refined notification `seen` vs `visited` semantics & OSC terminal parser**:
  - Added `visited` tracking and `markSeenOnFocus()` in `apps/stoa/src/notifications.ts` so passive focus settles routine replies without silently clearing actionable `approval` or `error` alerts.
  - Added pure zero-intrusion `parseOscTerminalSignals()` / `stripBidiControls()` in `packages/core/src/protocol/osc-status.ts` (OSC 7501, OSC 9, OSC 777, OSC 133;A).
- **Git atomic `indexToken` & per-repository serial write queue**:
  - Upgraded `packages/core/src/commit.ts` to serialize `commit()` and `openPr()` per canonical `git-common-dir` (shared across linked worktrees) and compute/verify an atomic `indexToken` (HEAD + staged index + merge/rebase/cherry-pick conflict state) before committing.
- **Zero-probe local dev server discovery & isolated preview**:
  - Added shared OS socket parsers (`packages/core/src/dev-ports.ts`), `apps/stoa/src/dev-ports.ts`, `apps/gateway/src/dev-ports.ts`, authenticated `GET /v1/dev-ports` and `GET /stoa/v1/dev-ports` (never proxying through the Gateway origin), and a sleek **Local dev servers** strip in `WorkspacePanel.tsx` with one-click Browser & local Simulator launch.
- **In-app Environment Health Doctor & lightweight `stoa` CLI (`stoa guide`)**:
  - Added `apps/stoa/src/doctor.ts` and `DoctorCard.tsx` in Settings → Runtime (`AdvancedTab.tsx` + Settings Search), checking Gateway/Relay, macOS TCC permissions, runtime binaries, simulators, CLI subscriptions, and active dev ports with secret-redacted report copying.
  - Added `scripts/stoa-cli.ts` (`bun run stoa -- guide|status|doctor|ports|sim ... --json`) for zero-intrusion agent-to-agent self-discovery.

## Affected Files

- `packages/core/src/protocol/state-version.ts`, `packages/core/src/protocol/osc-status.ts`, `packages/core/src/protocol/gateway-protocol.ts`, `packages/core/src/protocol/index.ts`, `packages/core/src/dev-ports.ts`, `packages/core/src/commit.ts`, `packages/core/src/index.ts`, `packages/core/package.json`
- `apps/gateway/src/commands.ts`, `apps/gateway/src/relay.ts`, `apps/gateway/src/dev-ports.ts`, `apps/gateway/src/routes.ts`, `apps/gateway/src/phone-api.ts`, `apps/stoa/src/gateway-script.ts`
- `apps/stoa/src/dev-ports.ts`, `apps/stoa/src/doctor.ts`, `apps/stoa/src/notifications.ts`, `apps/stoa/src/remote-client.ts`, `apps/stoa/src/gateway.ts`, `apps/stoa/src/controllers/phone-sync.ts`, `apps/stoa/src/controllers/remote-command-handler.ts`, `apps/stoa/src/components/WorkspacePanel.tsx`, `apps/stoa/src/components/EngineDrawer.tsx`, `apps/stoa/src/components/settings/DoctorCard.tsx`, `apps/stoa/src/components/settings/AdvancedTab.tsx`, `apps/stoa/locales/en.json`, `apps/stoa/locales/zh-CN.json`
- `scripts/stoa-cli.ts`, `package.json`
- `packages/core/src/kiteline-patterns.spec.ts`, `packages/core/src/commit.spec.ts`, `apps/stoa/src/notifications.test.ts`

## Verification

- Rebuilt `apps/stoa/src/gateway-script.ts` via `bun apps/gateway/build.ts`
- Live CLI smoke-test: `bun run stoa -- doctor --json` and `bun run stoa -- ports --json`
- Full quality gate: `bun run verify:all` (12/12 passing)
