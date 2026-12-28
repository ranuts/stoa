# `src/inference/` — Model Catalog, Local Engine & Tuning Layer

This layer owns everything related to **how local and cloud models are selected, launched, tuned, cached, and called**:

- **Local engine & hardware tuning**: `engine.ts` (`llama-server` / `mlx_lm.server` launch flags, speculative decoding, KV cache), `fit.ts` (RAM budget & context-mode assessment), `kv-cache.ts` (prompt KV slot persistence), `presets.ts` (sampling & thinking defaults).
- **Model catalog & acquisition**: `models.ts`, `model-names.ts`, `hf-search.ts`, `model-file-download.ts`.
- **Routing, cloud providers & wire client**: `router.ts`, `provider-pool.ts`, `cloud-presets.ts`, `client.ts`.

## Dependency Boundary (Enforced by `scripts/verify-quality.ts`)

- `src/inference/**` may depend only on shared primitives at `src/` root (`types.ts`, `secret-mask.ts`, `platform.ts`, `runtime-installer.ts`, `cli-backend.ts`, `gateway.ts`, `i18n.ts`, etc.).
- `src/inference/**` **MUST NOT** import from `src/harness/`, `src/components/`, `src/controllers/`, or `src/store/`.
