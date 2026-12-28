# `@stoa/core`

Shared domain types, security redaction primitives, and error classifiers for the Stoa monorepo.

## Responsibilities

- **Zero external or runtime dependencies**: pure TypeScript that runs identically inside `nsh` (QuickJS), Bun, Node.js, and Cloudflare Workers.
- **Canonical domain types (`src/types.ts`)**: messages, sessions, versions, tool-call records, artifacts, deliverables, turn telemetry (`TurnMetrics`), sampling presets (`PresetProfile`), backend identifiers (`EngineBackend`, `ReasoningEffort`), and OpenAI tool definitions (`OpenAIToolDef`).
- **Outbound secret masking & overflow classification (`src/secret-mask.ts`)**:
  - `maskSecretsForCloud(text)`: redacts OpenAI keys, Stripe keys, Slack tokens, GitHub PATs, Google API keys, AWS keys, PEM private keys, Bearer tokens, URI credentials, JWTs, and `.env`-style secret assignments before any text leaves the device to a cloud provider or hits a trace log.
  - `isContextOverflowError(errMsg)`: detects canonical context-limit errors across `llama-server`, OpenAI, Anthropic, and compatible providers so the harness can auto-compact and retry in place.

## Package Exports

| Subpath | Contents |
| --- | --- |
| `@stoa/core` | Barrel re-exporting all types and helpers |
| `@stoa/core/types` | All TypeScript interfaces and union types |
| `@stoa/core/secret-mask` | `maskSecretsForCloud`, `isContextOverflowError` |

## Usage

```ts
import { maskSecretsForCloud, isContextOverflowError } from "@stoa/core/secret-mask";
import type { ChatMessage, EngineBackend, TurnMetrics } from "@stoa/core/types";

const safe = maskSecretsForCloud("Authorization: Bearer sk-live-secret-token-value-12345");
// safe.text -> "Authorization: Bearer [REDACTED_BEARER_TOKEN]"
```

## Architecture Boundary

Enforced mechanically by `scripts/verify-quality.ts` (Check #12):
- **Must NOT** import `nsh`, `nsh/*`, `process`, or anything under `apps/`.
- Zero TypeScript type escapes (`@ts-ignore`, `@ts-expect-error`, `as any`).

## Testing

```bash
bun test packages/core
```
