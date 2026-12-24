# Stoa

Native macOS local LLM workbench built with [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) and [`llama.cpp`](https://github.com/ggml-org/llama.cpp).

## Features

- **Native macOS UI (AppKit / CoreText)**: Zero Electron, zero WebView; built with NSH TSX + Rust runtime.
- **Built for tuned `llama-server`**:
  - One-click presets (`Fast 9B`, `Deep Think`, `Triage 4B`, `Logic 12B`)
  - Dynamic `enable_thinking` toggle (auto-raises `max_tokens` to `4096` when Thinking is ON to prevent blank replies)
  - `cache_prompt: true` KV prefix reuse toggle for instant multi-turn prefill
  - Live per-turn telemetry (`tok/s`, `prefill s`, `cached tokens`, `N-gram` acceptance rate)
  - Collapsible reasoning trace display + `AbortController` stream stop

## Quick Start

1. Start `llama-server` locally:

```bash
llama-server \
  -hf HauhauCS/Qwen3.5-9B-Uncensored-HauhauCS-Aggressive:Q6_K \
  --host 127.0.0.1 --port 8080 \
  --jinja -c 16384 -fa on -ngl 99 \
  --spec-type ngram-simple \
  --spec-ngram-simple-size-n 6 \
  --spec-ngram-simple-size-m 32
```

2. Run Stoa natively on macOS (requires [NSH CLI](https://nsh.dev/docs/installation)):

```bash
nsh check
nsh test
nsh run
```

3. Package a standalone macOS `.app`:

```bash
nsh package --target macos
```
