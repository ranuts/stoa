# 2026-12-24 · Bootstrap Stoa on Longbridge NSH, Managed `llama-server`, and P0 Daily-Driver UX

## Background

Created `chaxus/stoa` (Private) as a lightweight native macOS workbench for local LLMs (`llama.cpp`), avoiding Electron's 400–800 MB RAM overhead on 16 GB machines while exposing first-class local inference controls (`--spec-type ngram-simple`, `cache_prompt: true`, `16K` / `32K Q8` KV cache, and dynamic `enable_thinking` budgets).

## Options & Decisions

- **Runtime choice (`longbridge/nsh` TSX + built-in Rust runtime)**: Chose NSH v0.11.0 over Electron/Tauri for native macOS AppKit / CoreText rendering, ~10 ms QuickJS bytecode builds, and native `process.spawn` / `fs/promises` / `Clipboard` modules without maintaining a separate custom Rust FFI crate.
- **Standard Edition distribution (~60 MB) over mandatory 16 GB bundle**: Bundling `llama-server` + dylibs inside `Stoa.app` removes Homebrew/CLI friction while keeping downloads small; `src/engine.ts` auto-discovers existing `.gguf` checkpoints in app data dir, `~/Library/Caches/llama.cpp`, and `~/.cache/huggingface/hub/` and falls back to `-hf` auto-download. `scripts/package-macos.sh` also supports `--bundle-models` for full offline builds.
- **P0 UX & Roadmap**: Documented a focused P0–P3 roadmap in `README.md` and shipped P0 immediately: collapsible `Thinking Trace` cards (collapsed by default), fenced code block parser with native `Copy`, per-message `Copy` + `Regenerate`, thread deletion, and debounced JSON persistence (`stoa-state.json`).

## File-Level Diff

- `nsh.json`, `tsconfig.json`, `.gitignore`: NSH app manifest (`com.chaxus.stoa`) and ignore rules (including `assets/bin/`).
- `src/types.ts`, `src/presets.ts`, `src/models.ts`: Core types, 4 tuned presets (`Fast 9B`, `Deep Think`, `Triage 4B`, `Logic 12B`), and 3 curated local models (`Qwen3.5-9B Q6_K`, `Gemma4-12B-QAT Q4_K_M`, `Gemma4-E4B Q6_K`).
- `src/client.ts`: OpenAI-compatible SSE streaming client parsing `delta.content`, `delta.reasoning_content`, and `llama-server` `timings` (`tok/s`, `prompt_ms`, `cache_n`, `draft_n_accepted`).
- `src/engine.ts`: Managed `llama-server` launcher using NSH `process.spawn` (`asset:/bin/llama-server` with Homebrew fallback), local `.gguf` + `mmproj` discovery, `/health` polling, and clean process teardown on switch/exit.
- `src/markdown.ts`, `src/storage.ts`: Streaming-safe fenced code block parser and debounced `stoa-state.json` persistence.
- `App.tsx`, `App.test.tsx`: Full native macOS split-pane UI + headless unit and UI tests.
- `scripts/package-macos.sh`: Standard Edition macOS bundler with dylib `@loader_path` rewriting and optional `--bundle-models`.
- `README.md`, `changelogs/README.md`: Architecture overview, P0–P3 roadmap, and changelog index.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 2/2 tests passed (`parseContentBlocks` + headless `App.tsx` workbench & toggle tests).
- `nsh build`: bundled cleanly to `.nsh/out` bytecode.
- `nsh run`: verified live native macOS AppKit window with hot reload.
