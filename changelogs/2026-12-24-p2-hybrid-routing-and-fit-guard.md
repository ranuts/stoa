# 2026-12-24 · Ship P2: Hybrid Local/Cloud Routing & Hardware Fit Guard

## Background

Implemented P2 of the Stoa roadmap to solve the two remaining real-world friction points on 16 GB personal computers: seamlessly falling back to a cloud API for heavy multi-file tasks without leaving Stoa, and warning users before launching a model + 32K KV combination that would spill into SSD swap.

## Options & Decisions

- **Real macOS RAM detection (`src/fit.ts`)**: Reads physical RAM via `/usr/sbin/sysctl -n hw.memsize` (no shell) and computes a conservative 68% safe model budget (`~10.9 GB` on 16 GB Macs), adding our measured `+1.27 GB` delta when `32K Q8` KV mode is toggled on.
- **Clean Local vs. Cloud request shaping (`src/client.ts`)**: Strips `llama.cpp`-specific keys (`cache_prompt`, `chat_template_kwargs`) and attaches `Authorization: Bearer <key>` when `route === "cloud"`, keeping compatibility with OpenAI, OpenRouter, DeepSeek, and other OpenAI-compatible gateways.
- **Unified Quick Ask routing**: `QuickAskPanel` automatically inherits the active Local or Cloud route.

## File-Level Diff

- `src/fit.ts`: Added `buildHardwareProfile`, `evaluateModelFit`, and `detectHardwareProfile`.
- `src/models.ts`: Added measured `rssGb` to each curated model spec.
- `src/types.ts`, `src/storage.ts`: Added `RouteTarget`, `CloudConfig`, and persisted `routeTarget` + `cloud` settings.
- `src/client.ts`, `src/QuickAsk.tsx`: Added hybrid Local/Cloud routing with auth header and endpoint normalization.
- `App.tsx`, `App.test.tsx`, `README.md`, `changelogs/README.md`: Added `Local` / `Cloud` switcher, inline Cloud config card, Fit Guard badges, unit/UI tests, and updated roadmap/changelogs.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 4/4 tests passed.
- `nsh build`: bundled cleanly to `.nsh/out` bytecode.
