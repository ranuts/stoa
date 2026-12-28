# `src/harness/` — Agent Execution Shell, Sandboxed Tools & Context Layer

This layer owns **how Stoa executes agent turns safely around any model**:

- **Agent orchestration**: `agent-runner.ts`, `tool-loop.ts`.
- **Sandboxed tools & schema**: `index.ts` (barrel), `tools/schema.ts`, `tools/sandbox.ts`, `tools/os-sandbox.ts`, `tools/executor.ts`.
- **Safety & approvals**: `hitl.ts`, `approvals.ts`, `permissions.ts`.
- **Context & memory**: `rag.ts`, `memory.ts`.
- **Observability & eval telemetry**: `trace.ts` (privacy-safe JSONL turn traces & summary metrics).

## Dependency Direction

- `src/harness/**` may consume `src/inference/**` (one-way: harness drives inference; inference never imports harness or UI).
