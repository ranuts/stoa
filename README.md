<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center">English | <a href="README.zh-CN.md">简体中文</a></p>

Native cross-platform local LLM workbench built with [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) and [`llama.cpp`](https://github.com/ggml-org/llama.cpp).

Stoa is designed around two principles: **native lightweight footprint** (AppKit / CoreText + Rust runtime, zero Electron RAM tax on 16 GB machines) and **first-class local performance controls** (`ngram-simple` zero-VRAM speculative decoding, `cache_prompt` KV prefix reuse, dynamic Thinking budgets, and one-click model switching).

## Features (Shipped)

- **Native macOS UI (AppKit / CoreText)**: Sub-second startup, tiny memory overhead, zero WebView.
- **Built-in `llama-server` Process Manager**:
  - Auto-discovers already-cached `.gguf` weights (app data dir, `~/Library/Caches/llama.cpp`, `~/.cache/huggingface/hub/`).
  - One-click launch or switch between `Qwen3.5-9B (Q6_K)`, `Gemma4-12B-QAT (Q4_K_M)`, and `Gemma4-E4B (Q6_K)` (auto-downloads via `-hf` when missing, cleanly stops the previous process so models never compete for RAM).
  - Auto-enables `--jinja`, Flash Attention (`-fa on`), GPU offload (`-ngl 99`), `16K` / `32K Q8` / `32K Q8/Q4` / `64K Q4` KV cache, 3-mode speculative decoding (`N-gram` / `Draft` / native `MTP`), curated specialist models (`Ministral-3-14B`, `Devstral-24B`, `Gemma4-26B-A4B`, `Qwen3.5-35B-A3B` with `--cpu-moe`), and SSD KV slot persistence (`--slot-save-path`).
  - Dual Apple Silicon engine switch (`llama.cpp` + `Apple MLX` via `mlx_lm.server` for 32 GB+ Macs).
  - Zero-latency heuristic **Auto-Router** (image -> 4B, hard debugging/math -> Thinking ON 4096, >14K chars -> Cloud) + zero-RAM **Local RAG & Rolling Compaction** (`src/rag.ts`) to slash cold Prefill on massive documents.
  - One-click copyable macOS GPU wired-memory unlock command (`sudo sysctl iogpu.wired_limit_mb=...`) calculated safely with 3 GB OS headroom.
- **P3 Lightweight Harness, MCP Host, Power & Security**:
  - One-click `JSON: ON` toggle injects `response_format: { type: "json_object" }` (GBNF grammar masking on `llama-server`) for 0% JSON syntax errors
  - Curated 4-tool local harness + standard Streamable HTTP **MCP Host** (`initialize` / `tools/list` / `tools/call`, capped at <= 8 active tools total) with `<= 2,400`-char output compaction
  - **Idle Auto-Unload** (`10m` default: auto-saves KV slot to SSD and stops `llama-server` to free RAM) + **Eco Mode** (`-b 512 -ub 256` for cooler/quieter battery use) + **Offline TTS & STT** (macOS `/usr/bin/say`, Windows `System.Speech`, Linux `espeak-ng`, plus offline `whisper-cli` voice capture) + **Cross-Platform Secret Store** (macOS Keychain, Windows DPAPI, Linux `secret-tool`, never written in plaintext JSON)
- **Workbench UX, File RAG, Local AI Gateway & Distribution**:
  - Decluttered main bar + collapsible **Engine & Tuning Drawer** (`src/components/EngineDrawer.tsx`, `Sidebar.tsx`, `MessageList.tsx`)
  - **File-Mounted Local RAG** (`+ Doc` via native `Picker.pickFiles`), **External GGUF Scanner** (LM Studio / Ollama / HuggingFace / llama.cpp caches) + resumable HTTP Range downloader (`curl -C -`)
  - **Thread Search**, **Markdown Export** (`Export MD`), and **Edit & Branch** conversation forking (`src/session-utils.ts`)
  - **Local OpenAI-Compatible AI Gateway** (`scripts/stoa-gateway.mjs`, `http://127.0.0.1:11435/v1`) so Cursor, VS Code, Zed, or Claude Code share Stoa's local/cloud routing
  - macOS `.dmg` packager with optional Developer ID signing & notarization (`scripts/package-dmg.sh`) + built-in `nsh/updater` update check
- **P2 Hybrid Routing & Hardware Fit Guard**:
  - One-click `Local` / `Cloud` route switcher supporting any OpenAI-compatible cloud endpoint (OpenAI, OpenRouter, DeepSeek, etc.) with masked API key persisted locally
  - Automatic macOS RAM detection (`sysctl -n hw.memsize`) with live `Fits` / `Tight` / `Swap Risk` badges on every model card (dynamically recalculating when switching between `16K` and `32K Q8` KV cache)
- **P1 Multimodal & Quick Entry**:
  - Pick local images (`+ Img`) or paste screenshots from macOS clipboard (`Paste`) and send OpenAI `image_url` data URIs straight to `llama-server` (`mmproj`) for 2.7s offline OCR
  - macOS Menu Bar `Tray` integration + global `⌘⇧K` (`mod+shift+k`) floating **Quick Ask** panel (`kind="panel"`, `level="floating"`, `closeOnEscape`) with image paste and one-click Copy
- **P0 Daily-Driver UX**:
  - Collapsible `Thinking Trace` cards (collapsed by default so reasoning never floods the viewport)
  - Fenced code block cards with language labels and one-click native `Copy` (`Clipboard.writeText`)
  - Per-message `Copy` and `Regenerate` actions + live `tok/s`, `prefill`, `cache`, and `N-gram` telemetry
  - Automatic local persistence (`stoa-state.json`) for threads and runtime settings

## Roadmap

| Phase | Focus | Planned Capabilities | Status |
| --- | --- | --- | --- |
| **P0** | Daily-driver core UX | Collapsible Thinking cards, fenced code cards with one-click Copy, Regenerate, thread delete, local JSON persistence | Done |
| **P1** | Multimodal & quick entry | Pick/paste images & screenshot OCR (OpenAI `image_url`), macOS menu bar `Tray` + global `⌘⇧K` Quick Ask floating `<Window>` | Done |
| **P2** | Hybrid routing & Fit Guard | One-click `Local` / `Cloud` OpenAI-compatible fallback routing + macOS RAM Fit Guard (`Fits / Tight / Swap Risk`) | Done |
| **P3** | Lightweight Harness | Built-in GBNF `json_object` structured-output toggle + curated 4-tool local loop with automatic output compaction | Done |

## Development

Requires [NSH CLI](https://nsh.dev/docs/installation) (`brew install longbridge/tap/nsh`) and `llama.cpp` (`brew install llama.cpp`):

```bash
nsh check
nsh test
nsh run
```

## Multi-Platform Support & Packaging

Built once on [Longbridge NSH](https://github.com/longbridge/nsh), Stoa adapts natively across all 5 platforms:

| Platform | Native UI Backend | Inference Mode | Packaging Command |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | Built-in `llama-server` (Metal) + Tray + `⌘⇧K` Quick Ask + Cloud | `bash scripts/package.sh macos` (add `--bundle-models` for offline full bundle) |
| **Windows** | Win32 / DirectWrite | Built-in `llama-server.exe` (CUDA/Vulkan/CPU) + Tray + `Ctrl+⇧K` + Cloud | `pwsh scripts/package-windows.ps1` or `bash scripts/package.sh windows` |
| **Linux** | GTK 4 / Pango | Built-in `llama-server` + `/proc/meminfo` Fit Guard + `Ctrl+⇧K` + Cloud | `bash scripts/package.sh linux` |
| **iOS** | UIKit / CoreText | Safe-area responsive drawer + LAN `llama-server` over Wi-Fi + Cloud | `bash scripts/package.sh ios` |
| **Android** | Native Android Views | Safe-area responsive drawer + LAN `llama-server` over Wi-Fi + Cloud | `bash scripts/package.sh android` |

GitHub Actions (`.github/workflows/build-all.yml`) automatically runs `nsh check`, `nsh test`, `nsh build`, and cross-platform packaging for macOS, Linux, and Windows.

## Changelogs

See [`changelogs/README.md`](changelogs/README.md) for chronological design decisions, trade-offs, and verification logs.

## License

[MIT](LICENSE) © 2026 chaxus
