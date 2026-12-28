# `apps/stoa/src/inference/` — Model Catalog, Local Engine & Tuning Layer

This layer wraps `@stoa/inference` for the native `nsh` client and owns everything related to **how local and cloud models are selected, launched, tuned, cached, and called**:

- **Local engine & hardware tuning**: `engine.ts` (`llama-server` / `mlx_lm.server` / `fermion` launch flags, speculative decoding, KV cache), `fit.ts` (RAM budget & context-mode assessment), `kv-cache.ts` (prompt KV slot persistence), `presets.ts` (sampling & thinking defaults).
- **Model catalog & acquisition**: `models.ts`, `model-names.ts`, `hf-search.ts`, `model-file-download.ts`.
- **Routing, cloud providers & wire client**: `router.ts`, `provider-pool.ts`, `cloud-presets.ts`, `client.ts`.

## Dependency Boundary (Enforced by `scripts/verify-quality.ts`)

- `apps/stoa/src/inference/**` may depend only on `@stoa/core`, `@stoa/inference`, and shared primitives at `apps/stoa/src/` root (`types.ts`, `secret-mask.ts`, `platform.ts`, `runtime-installer.ts`, `cli-backend.ts`, `gateway.ts`, `i18n.ts`, etc.).
- `apps/stoa/src/inference/**` **MUST NOT** import from `apps/stoa/src/harness/`, `apps/stoa/src/components/`, `apps/stoa/src/controllers/`, or `apps/stoa/src/store/`.
