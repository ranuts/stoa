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

### macOS (Apple Silicon)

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

### First Launch (30 seconds to chat)

1. **Launch Stoa** — Hardware Fit Guard automatically detects your RAM and recommends the best local model (`Qwen3.5-9B` for 16 GB, `Qwen3.5-35B-A3B` for 32 GB+).
2. **Pick or import a model (`⌘M`)** — Click **Download & Start** for a one-click download, drag-and-drop any local `.gguf` file into the window, or let Stoa auto-reuse your existing **Ollama / LM Studio / HuggingFace** GGUF caches.
3. **Start chatting** — Type a question directly, press `⌘O` to bind a local project folder for code inspection & tools, or open **Settings (`⌘,`) → Integrations** to enable live Chrome search, Context7 docs MCP, or a Cloud API fallback.

## Highlights

- **Seamless Auto-Lifecycle & Background Menu Bar Mode**
  - Automatically warms up your last used local model on launch and restores its KV slot.
  - Closing the main window hides Stoa to the macOS Menu Bar (`⌘⇧K` Quick Ask & Local AI Gateway stay ready); idle/background sleep saves KV to SSD and frees 6–9 GB RAM, then auto-wakes on your next prompt.
- **Max-Performance Local Inference (`llama.cpp` + Apple MLX)**
  - Defaults to `32K Q8` KV cache (`-c 32768 -ctk q8_0 -ctv q8_0`), Flash Attention (`-fa on`), GPU offload (`-ngl 99`), `N-gram` speculative decoding (plus `Draft` / native `MTP`), and `--cpu-moe` offload for Sparse MoE models.
  - External GGUF discovery (Stoa / LM Studio / Ollama / HuggingFace / `llama.cpp`), custom local `.gguf` import, resumable `curl -C -` downloads with progress & cancel, live process RSS memory monitor, and Hardware Fit Guard.
- **Proactive Web Grounding & Connectors / MCP Directory**
  - Searchable **Connectors & MCP Directory** supporting one-click **Local Chrome (`chrome-devtools-mcp --autoConnect`)**, **Context7 Docs MCP**, custom Streamable HTTP MCP servers, **Local AI Gateway (`:11435`)**, and Keychain-encrypted Cloud APIs.
  - LLM-rewritten live web grounding with real-time weather/market fast-paths, Chrome-first search when connected, and clickable source citation chips.
- **Local Workspace, Right Artifacts Dock & Autonomous Agent**
  - Bind any local folder (`⌘O`) to open the **Right Workspace & Artifacts Dock** (`Files | Artifact` tabs, live Maple Mono code preview, 1-click `@` RAG mount, `Finder / Term / Code` open buttons, and `FileDialog.saveFile` export).
  - N-step autonomous tool loop (up to 8 steps) with `RepeatCallGuard`, oversized output spill, line-sliced file reading, `read_chrome_tab`, macOS automation (`run_shell`, `run_applescript`, `open_app_or_url`), collapsible tool timeline cards, and tiered permission policies (`Ask / Read-Only / Auto`).
- **Flagship Native UX & Personalization**
  - Sculptural `2+2` Composer (`+` menu, inline Model quick-switcher popover, folder pill, Voice & Send), global `⌘K` Command & Full-Text Search Palette with body snippets, right-click sidebar menus with date grouping, and custom `/` Skills.
  - Full-canvas **Scheduled Tasks** automation page with starter templates, cross-session **Memory** in Settings, native mouse text selection, clickable `openUrl` links, syntax-highlighted code blocks, and EMA-paced block-cached smooth streaming Markdown.
  - Split `index.json` + `threads/<id>.jsonl` durable storage, Cloud secret masking, offline TTS/STT, and bilingual `EN / 简体中文` + `ranui` Light/Dark/Auto theme.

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

| Platform | Native UI Backend | Packaging Command |
| --- | --- | --- |
| **macOS** | AppKit / CoreText | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` (Homebrew Cask: `packaging/homebrew/stoa.rb`) |
| **Windows** | Win32 / DirectWrite | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | `bash scripts/package.sh linux` |
| **iOS** | UIKit / CoreText | `bash scripts/package.sh ios` |
| **Android** | Native Android Views | `bash scripts/package.sh android` |

## Changelogs

See [`changelogs/README.md`](changelogs/README.md) for chronological architecture decisions and verification logs.

## License

[MIT](LICENSE) © 2026 chaxus
