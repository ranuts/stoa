<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center">English | <a href="README.zh-CN.md">简体中文</a></p>

Native cross-platform local LLM workbench built with [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) and [`llama.cpp`](https://github.com/ggml-org/llama.cpp).

Stoa is built around two principles: **native lightweight footprint** (AppKit / Win32 / GTK4 / UIKit / Android + Rust runtime, ~27 MB self-contained macOS DMG with bundled `llama-server` + Metal backends, zero Homebrew / Electron tax) and **maximum out-of-the-box local performance** (`32K Q8` KV cache, zero-VRAM `N-gram` speculative decoding, `cache_prompt` + SSD KV slot persistence, seamless auto-start/auto-unload lifecycle, and an autonomous local Agent harness).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/screenshot-light.png" />
    <img src="assets/screenshot-light.png" alt="Stoa Local LLM Workbench" width="880" />
  </picture>
</p>

## Quick Start (One-Click Install)

### macOS (Apple Silicon) — Zero Dependencies

> **Everything is bundled inside `Stoa.app`** (`llama-server` + Metal GPU / Accelerate / Apple Silicon CPU backends). **You do NOT need Homebrew or `llama.cpp` installed.** Only the GGUF model weights are downloaded on first launch (or automatically reused from existing Ollama / LM Studio / HuggingFace caches).

**Option 1 — One-line install (recommended)**

```bash
curl -fsSL https://raw.githubusercontent.com/chaxus/stoa/main/scripts/install.sh | bash
```

Downloads the latest `Stoa-macos.dmg` (or builds from source if no release is published yet), installs `/Applications/Stoa.app`, clears the unsigned quarantine flag, and launches Stoa automatically.

**Option 2 — Direct DMG Download**

1. Download **`Stoa-macos.dmg`** from [GitHub Releases](https://github.com/chaxus/stoa/releases/latest).
2. Drag **`Stoa.app`** into **`Applications`**.
3. Since Stoa is ad-hoc signed, if macOS says *"Stoa is damaged"* or *"unidentified developer"*, run once in Terminal:
   ```bash
   xattr -cr /Applications/Stoa.app
   ```

**Option 3 — Homebrew Cask**

```bash
brew install --cask --no-quarantine https://raw.githubusercontent.com/chaxus/stoa/main/packaging/homebrew/stoa.rb
```

### Windows (x64) — Zero Dependencies

1. Download **`Stoa-windows-x64.zip`** from [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) (bundles `llama-server.exe` + runtime DLLs).
2. Unzip and run **`Stoa.exe`**.

### Linux (x64) — Zero Dependencies

1. Download **`Stoa-linux-x64.tar.gz`** from [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) (bundles `llama-server` + `libllama`/`libggml` shared libraries).
2. Extract and run:
   ```bash
   tar -xzf Stoa-linux-x64.tar.gz -C stoa && ./stoa/Stoa
   ```

### iOS & Android (Companion Mode)

Because mobile OS sandboxes restrict spawning desktop `llama-server` binaries, build Stoa for iOS/Android with `bash scripts/package.sh ios|android` and point it to your Mac/PC's **Local AI Gateway (`:11435`)** over LAN (Settings → Integrations) or any OpenAI-compatible Cloud API.

### First Launch (30 seconds to chat)

1. **Launch Stoa** — Hardware Fit Guard automatically detects your RAM and recommends the best local model (`Qwen3.5-9B` for 16 GB, `Qwen3.5-35B-A3B` for 32 GB+).
2. **Pick or import a model (`⌘M`)** — Click **Download & Start** for a one-click download, drag-and-drop any local `.gguf` file into the window, or let Stoa auto-reuse your existing **Ollama / LM Studio / HuggingFace** GGUF caches.
3. **Start chatting** — Type a question directly, press `⌘O` to bind a local project folder for code inspection & tools, open **Settings (`⌘,`) → Models → Cloud Providers** to configure DeepSeek / ChatGPT / Claude / Grok or any Custom OpenAI-compatible endpoint, or open **Settings → Integrations** to connect local Chrome search or Context7 docs MCP.

## Highlights

- **Unified Turn Process & Borderless Reasoning** — Streaming reasoning and tool steps unfold cleanly in a live timeline with a real-time elapsed timer, then quietly collapse into a single hairline header (`Thought for 4.2s · 1 search ›`) once settled, paired with deterministic `ranlexer` AST Markdown/LaTeX rendering and native `<Link>` hover cursors.
- **Dual-Channel Live Web Search & Workspace Read Sandbox** — Ground answers via your open local Chrome (`chrome-devtools-mcp`) or an optional Keychain-stored Cloud Search API (Tavily / Brave Search, requiring zero macOS Full Disk Access), protected by a workspace read sandbox that guards sensitive files (`.env`, `.ssh`, keychains) against indirect prompt injection, plus one-click macOS System Permissions diagnostics in Settings.
- **Seamless Auto-Lifecycle & Background Menu Bar Mode**
  - Automatically warms up your last used local model on launch and restores its KV slot.
  - Closing the main window hides Stoa to the macOS Menu Bar (`⌘⇧K` Quick Ask & Local AI Gateway stay ready); idle/background sleep saves KV to SSD and frees 6–9 GB RAM, then auto-wakes on your next prompt.
- **Max-Performance Local Inference (`llama.cpp` + Apple MLX)**
  - Defaults to `32K Q8` KV cache (`-c 32768 -ctk q8_0 -ctv q8_0`), Flash Attention (`-fa on`), GPU offload (`-ngl 99`), `N-gram` speculative decoding (plus `Draft` / native `MTP`), and `--cpu-moe` offload for Sparse MoE models.
  - External GGUF discovery (Stoa / LM Studio / Ollama / HuggingFace / `llama.cpp`), custom local `.gguf` import, resumable `curl -C -` downloads with progress & cancel, live process RSS memory monitor, and Hardware Fit Guard.
- **Proactive Web Grounding & Connectors / MCP Directory**
  - Searchable **Connectors & MCP Directory** supporting one-click **Local Chrome (`chrome-devtools-mcp --autoConnect`)**, **Context7 Docs MCP**, custom Streamable HTTP MCP servers, and **Local AI Gateway (`:11435`)**.
  - Official **Local Chrome (`chrome-devtools-mcp`)** search grounding with post-retrieval relevance filtering, Human-in-the-Loop setup prompt (or instant Local-Only mode), and clickable source citation chips.
- **Provider-First Cloud Models (Optional Hybrid)**
  - Dedicated **Settings → Models → Cloud Providers** collapsible list with independent OS Keychain keys, editable Base URLs, live `GET /v1/models` fetching, manual model IDs, native **Anthropic Messages API** support (`Claude`), plus **DeepSeek**, **ChatGPT (OpenAI)**, **Grok (xAI)**, and **Custom OpenAI-Compatible** gateways (OpenRouter, SiliconFlow, One-API, vLLM).
- **Local Workspace, Right Artifacts Dock & L3–L4 HITL Agent**
  - Bind any local folder (`⌘O`) to open the **Right Workspace & Artifacts Dock** (`Files | Artifact` tabs, live Maple Mono code preview, 1-click `@` RAG mount, `Finder / Term / Code` open buttons, and `FileDialog.saveFile` export).
  - N-step autonomous tool loop (up to 8 steps) with `RepeatCallGuard`, oversized output spill, line-sliced file reading, `read_chrome_tab`, `ask_user` mid-task clarification, macOS automation (`run_shell`, `run_applescript`, `open_app_or_url`), fine-grained command/directory approval scopes, feedback-on-deny, file diff preview + 1-click Undo, and a 3-mode Permission selector (`Ask / Read-Only / Auto`).
- **Flagship Native UX & Personalization**
  - Ultra-clean Composer (`+` menu, inline Local/Cloud Model switcher with exact Downloaded/Download badges, 3-option Permission popover, Queue vs Immediate Steer mid-stream behavior, and drag-and-drop GGUF/RAG/Image support), global `⌘K` Command & Full-Text Search Palette, right-click sidebar menus with date grouping & 2-step delete guard, and custom `/` Skills.
  - Full-canvas **Scheduled Tasks** automation page with starter templates, cross-session **Memory** in Settings, native mouse text selection, clickable `openUrl` links, syntax-highlighted code blocks, and EMA-paced block-cached smooth streaming Markdown.
  - Split `index.json` + `threads/<id>.jsonl` durable storage, Cloud secret masking, bilingual `EN / 简体中文` metrics & UI, and `ranui` Light/Dark/Auto theme.

## Keyboard Shortcuts (macOS)

| Shortcut | Action |
| --- | --- |
| `⌘K` | Open Command & Full-Text Search Palette |
| `⌘N` | New Thread |
| `⌘O` | Bind Local Workspace Folder |
| `⌘\` | Toggle Sidebar |
| `⌘M` | Open Models |
| `⌘,` | Open Settings |
| `⌘T` | Toggle Deep Thinking |
| `⌘⇧W` | Toggle Live Web Search |
| `⌘⇧K` | Global Floating Quick Ask |
| `Esc` | Dismiss Overlay / Stop Generation |

## Development

Requires [NSH CLI](https://nsh.dev/docs/installation) (`brew install longbridge/tap/nsh`) and `llama.cpp` (`brew install llama.cpp`):

```bash
nsh check
nsh test
nsh run
```

## Multi-Platform Support & Packaging

Built once on [Longbridge NSH](https://github.com/longbridge/nsh), Stoa packages natively across 5 platforms:

| Platform | Native UI Backend | Bundled Engine | Packaging Command |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | **Self-contained** (`llama-server` + Metal/Accelerate/CPU dylibs embedded in `Stoa.app`, ~27 MB DMG) | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | Embeds `llama-server.exe` + DLLs when on `PATH` (`Stoa-windows-x64.zip`); otherwise install `llama.cpp` or use Cloud API | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | Embeds `llama-server` + `libllama`/`libggml` `.so` when on `PATH` (`Stoa-linux-x64.tar.gz`); otherwise install `llama.cpp` | `bash scripts/package.sh linux` |
| **iOS** | UIKit / CoreText | Connects to LAN Stoa Desktop (`:11435` Local AI Gateway / `llama-server`) or Cloud API | `bash scripts/package.sh ios` |
| **Android** | Native Android Views | Connects to LAN Stoa Desktop (`:11435` Local AI Gateway / `llama-server`) or Cloud API | `bash scripts/package.sh android` |

> **Note for Windows / Linux local builds:** Download a prebuilt [`llama.cpp` release](https://github.com/ggml-org/llama.cpp/releases) and add `llama-server` to `PATH` before running the packaging script to produce a self-contained bundle. On **iOS / Android**, enable **Local AI Gateway (`:11435`)** in Stoa Desktop → Settings → Integrations to share your Mac/PC's local models over LAN.

## Changelogs

See [`changelogs/README.md`](changelogs/README.md) for chronological architecture decisions and verification logs.

## License

[MIT](LICENSE) © 2026 chaxus
