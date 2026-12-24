# Stoa

Native macOS local LLM workbench built with [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) and [`llama.cpp`](https://github.com/ggml-org/llama.cpp).

## Features

- **Native macOS UI (AppKit / CoreText)**: Zero Electron, zero WebView; built with NSH TSX + Rust runtime.
- **Built-in `llama-server` Process Manager**:
  - Automatically discovers already-cached `.gguf` weights (app data dir, `~/Library/Caches/llama.cpp`, and `~/.cache/huggingface/hub/`)
  - One-click launch or switch between `Qwen3.5-9B (Q6_K)`, `Gemma4-12B-QAT (Q4_K_M)`, and `Gemma4-E4B (Q6_K)` right from the sidebar (auto-downloads via `-hf` if not cached yet, and stops the previous process so models never fight for RAM)
  - Automatically enables `--jinja`, Flash Attention (`-fa on`), GPU offload (`-ngl 99`), and zero-VRAM N-gram speculative decoding (`--spec-type ngram-simple`)
- **Tuned Chat Experience**:
  - One-click presets (`Fast 9B`, `Deep Think`, `Triage 4B`, `Logic 12B`)
  - Dynamic `enable_thinking` toggle (auto-raises `max_tokens` to `4096` when Thinking is ON)
  - `cache_prompt: true` KV prefix reuse toggle + `16K` / `32K Q8` context switch
  - Live per-turn telemetry (`tok/s`, `prefill s`, `cached tokens`, `N-gram` acceptance rate)

## Development

Requires [NSH CLI](https://nsh.dev/docs/installation) (`brew install longbridge/tap/nsh`) and `llama.cpp` (`brew install llama.cpp`):

```bash
nsh check
nsh test
nsh run
```

## Packaging Self-Contained `Stoa.app`

Standard Edition (~60 MB, embeds `llama-server` + dylibs; models download on first click or reuse local cache):

```bash
bash scripts/package-macos.sh
```

Full Offline Edition (~16 GB, embeds cached `.gguf` weights inside `Stoa.app/Contents/Resources/models/`):

```bash
bash scripts/package-macos.sh --bundle-models
```
