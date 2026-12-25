<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center">
  <a href="https://stoa.chaxus.com">Web Workbench</a> ·
  <a href="https://stoa.chaxus.com/download">Download</a> ·
  <a href="https://github.com/chaxus/stoa/releases/latest">Releases</a> ·
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

Native cross-platform local LLM & Agent workbench built with [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) and [`llama.cpp`](https://github.com/ggml-org/llama.cpp) — running natively across **macOS, Windows, Linux, iOS, Android**, plus a zero-install **Web Workbench** at **[stoa.chaxus.com](https://stoa.chaxus.com)**.

Stoa combines a **native lightweight footprint** (AppKit / Win32 / GTK4 / UIKit / Android + Rust runtime, ~14 MB slim bundles with 1-click on-demand `llama-server` install, zero Electron tax), **maximum out-of-the-box local performance** (`32K Q8` KV cache, zero-VRAM `N-gram` speculative decoding, SSD KV slot persistence, seamless auto-start/auto-unload), a **Mobile Companion & Remote Desktop bridge** (run prompts, approve HITL tool calls, switch across multiple computers, and view/control your Mac screen over LAN Wi-Fi or a self-hosted 5G Cloudflare Worker relay), and an instant **Web Workbench** (`BYOK` Cloud APIs + 5G Remote Desktop pairing).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png" />
    <img src="docs/screenshot-light.png" alt="Stoa Native Local LLM Workbench" width="880" />
  </picture>
</p>

## Quick Start

### Web Workbench — Zero Install

- **Try instantly in browser**: Open **[stoa.chaxus.com](https://stoa.chaxus.com)** — stream an interactive preview immediately with zero sign-up, bring your own Cloud API key (OpenRouter / OpenAI / Anthropic / Gemini / DeepSeek), or pair over 5G Relay to control your desktop's local models and workspace.
- **All-platform Download Portal**: Visit **[stoa.chaxus.com/download](https://stoa.chaxus.com/download)** (also serves [`/llms.txt`](https://stoa.chaxus.com/llms.txt) and [`/releases.json`](https://stoa.chaxus.com/releases.json) for AI agents and automated installers).

### macOS (Apple Silicon) — Slim Native Bundle

> **Slim ~14 MB native macOS bundle (`Stoa.app`)** with automatic 1-click on-demand `llama-server` install — or instant reuse of existing Homebrew `llama.cpp`, Ollama, LM Studio, or HuggingFace GGUF caches.

**Option 1 — One-line install (recommended)**

```bash
curl -fsSL https://raw.githubusercontent.com/chaxus/stoa/main/scripts/install.sh | bash
```

**Option 2 — Direct DMG Download**

1. Download **`Stoa-macos.dmg`** from [stoa.chaxus.com/download](https://stoa.chaxus.com/download) or [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) and drag **`Stoa.app`** into **`Applications`**.
2. Since Stoa is ad-hoc signed, if macOS warns about an unidentified developer, run once:
   ```bash
   xattr -cr /Applications/Stoa.app
   ```

**Option 3 — Homebrew Cask**

```bash
brew install --cask --no-quarantine https://raw.githubusercontent.com/chaxus/stoa/main/packaging/homebrew/stoa.rb
```

### Windows & Linux (x64)

- **Windows**: Download **`Stoa-windows-x64.zip`** from [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) (or build with `pwsh scripts/package-windows.ps1`), unzip, and run **`Stoa.exe`**.
- **Linux**: Download **`Stoa-linux-x64.tar.gz`** (or build with `bash scripts/package.sh linux`), extract (`tar -xzf Stoa-linux-x64.tar.gz -C stoa`), and run `./stoa/Stoa`.

### Android & iOS (Mobile Companion 2.0 + Remote Desktop)

- **Android**: Download **`Stoa-android.apk`** from [stoa.chaxus.com/download](https://stoa.chaxus.com/download) or [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) (or build locally with `nsh package --target android`).
- **iOS**: Download **`Stoa-ios.zip`** (unsigned `.app` archive for Xcode / AltStore / SideStore) from [GitHub Releases](https://github.com/chaxus/stoa/releases/latest), or run `nsh run --target ios` from macOS with Xcode.
- **Pair with Desktop in 2 taps**:
  1. On Desktop Stoa, open **Settings → Network & Access → Local AI Gateway**, click **Start**, and click **Copy Pair Link** (uses zero-setup LAN Wi-Fi by default; optionally configure your own self-hosted 5G Cloudflare Worker relay right inside Settings — see [`relay/README.md`](relay/README.md)).
  2. On Mobile Stoa, choose **Pair with Desktop** on first run (or open **Settings → Network & Access**) and tap **Paste from Clipboard & Connect**.

## Highlights

- **Web Workbench (`stoa.chaxus.com`) & Monochrome Editorial Download Site (`site/`)**
  - **Instant Browser Workbench (`/`)**: Compiles Stoa's own `nsh` UI to Web with browser `Storage` persistence, Cloud-API-first routing, 5G Remote Desktop Relay support, zero-friction interactive preview streaming before configuring an API key, and contextual native-app upgrade triggers.
  - **Agent- & SEO-Ready Download Route (`/download`)**: Built with `ranui`, `@alixex/ranview`, and `ranuts` on Cloudflare Workers Static Assets — zero-JS SSR HTML, `SoftwareApplication` & `FAQPage` JSON-LD, Light/Dark screenshots, plus machine-readable `/llms.txt` and `/releases.json`.
- **Mobile Companion 2.0, Multi-Desktop Switcher & Remote Screen Control**
  - **Mobile-Native UX**: 2-path first-run onboarding (Pair Desktop vs Cloud API), Master-Detail Settings & Bottom-Sheet modals, 3-step `Network` pairing wizard, and a centered TopBar device/model pill.
  - **Multi-Desktop Management**: Pair one phone with multiple computers (home Mac, office MacBook, Linux workstation) via hostname-tagged `stoa://pair` links stored encrypted in OS Keychain; switch active machines in 1 tap from the Mobile TopBar with on-demand online status probing.
  - **Zero-Idle-Cost 5G Relay (`relay/`)**: Self-host your own Cloudflare Workers + Durable Objects relay with **WebSocket Hibernation** (0 idle polling requests) and optional edge `RELAY_SECRET` owner auth (`403` before touching any Durable Object). Desktop automatically holds a zero-permission macOS `caffeinate` assertion while the bridge is running so the display can sleep without dropping your connection.
  - **Interactive Remote Desktop Viewer**: Open a live on-demand view of your Mac screen right inside Mobile Stoa — tap to left-click, double-tap to double-click, long-press to right-click, scroll up/down, and send CJK/English text & shortcuts (`⏎`, `Esc`, `Tab`, `⌫`, `⌘C`, `⌘V`, `⌘Z`, arrows).
- **Local AI Gateway (`:11435`), Official CLI Backends & Compliant Failover Pool**
  - Exposes both **OpenAI (`/v1/chat/completions`)** and **Anthropic (`/v1/messages`)** protocols with 1-click **Claude Code** launch command copy, `Bearer` / `x-api-key` auth, and strict origin/host guards.
  - Built-in **1-click Localhost Scanner** (`Ollama` / `LM Studio` / `LiteLLM` / `Magpie`), official **OpenRouter OAuth PKCE** 1-click sign-in, compliant **Official CLI subprocess backends** (`cli://claude`, `cli://codex`, `cli://gemini`), and a visual **Failover Chain** with per-provider cooldown & daily usage tracking.
- **Max-Performance Local Inference (`llama.cpp` + Apple MLX)**
  - Defaults to `32K Q8` KV cache, Flash Attention, full GPU offload, `N-gram` speculative decoding (plus `Draft` / native `MTP`), `--cpu-moe` offload for Sparse MoE models, in-app **HuggingFace GGUF Hub** search, resumable downloads, live RSS RAM monitor, Hardware Fit Guard, and seamless menu-bar auto-unload/auto-wake.
- **Full-Window Settings, Multi-MCP Directory & One-Click Connectors**
  - Claude Desktop / Linear-style **Full-Window Settings View** (`⌘F` global search across `General`, `Assistant`, `Models`, `Connectors`, `Network & Access`, `Privacy & Security`, and `Runtime & Engine`).
  - Searchable **Connectors & Multi-MCP Directory** (`mcp.json` HTTP + Stdio) with 1-click **Google Chrome (`chrome-devtools-mcp`)**, **Google Gmail OAuth**, **GitHub**, **Context7 Docs**, and optional Cloud Search API (Tavily / Brave).
- **Sandboxed L3–L4 Agent Harness & Workbench Craft**
  - Bind any local folder (`⌘O`) for the **Right Workspace & Artifacts Dock** (`Files | Artifact | Changes` with 1-click Undo), parallel read-only workspace search (`glob_files` / `search_workspace`), N-step autonomous loop with `RepeatCallGuard`, `ask_user`, macOS **Seatbelt (`sandbox-exec`)** workspace-write shell sandbox, component-wise symlink & sensitive-path guard (`.env`, `.ssh`, keychains), and centralized outbound Cloud secret masking.
  - Unified collapsible **Turn Process** timeline, zero-regex `ranlexer` AST Markdown/LaTeX/diff rendering, side-by-side **`/compare` Arena**, offline **`/voice` dictation**, **Scheduled Tasks**, persistent **Memory**, `⌘K` Command & Fuzzy Search Palette, and bilingual `EN / 简体中文` UI.

## Keyboard Shortcuts (macOS)

| Shortcut | Action |
| --- | --- |
| `⌘K` | Open Command & Full-Text Search Palette |
| `⌘N` | New Thread |
| `⌘O` | Bind Local Workspace Folder |
| `⌘\` | Toggle Sidebar |
| `⌘M` | Open Models |
| `⌘,` | Open Full-Window Settings (`⌘F` to search inside Settings) |
| `⌘T` | Toggle Deep Thinking |
| `⌘⇧W` | Toggle Live Web Search |
| `⌘⇧K` | Global Floating Quick Ask |
| `Esc` | Dismiss Overlay / Stop Generation |

## Development

100% **Bun + TypeScript** with [Longbridge NSH CLI](https://nsh.dev/docs/installation) (`brew install longbridge/tap/nsh`) and optional `llama.cpp` (`brew install llama.cpp`):

```bash
bun install
bun scripts/verify-quality.ts
nsh check
nsh test
nsh run
```

To build or preview the unified Web Workbench + `/download` site (`stoa.chaxus.com`):

```bash
cd site && bun install && bun run build
```

## Multi-Platform Support & Packaging

Built once on [Longbridge NSH](https://github.com/longbridge/nsh), Stoa targets 5 native platforms plus the Web:

| Platform | UI Backend | Engine / Bridge | Packaging Command |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | Slim bundle (`~14 MB` DMG) + 1-click on-demand `llama-server` / MLX / local cache reuse | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | On-demand `llama-server.exe` or bundled when on `PATH` (`Stoa-windows-x64.zip`) | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | On-demand `llama-server` or bundled `libllama`/`libggml` (`Stoa-linux-x64.tar.gz`) | `bash scripts/package.sh linux` |
| **Android** | Native Android Views | Mobile Companion 2.0 + Remote Screen (LAN Wi-Fi / 5G Relay) + Cloud APIs | `nsh package --target android` |
| **iOS** | UIKit / CoreText | Mobile Companion 2.0 + Remote Screen (LAN Wi-Fi / 5G Relay) + Cloud APIs | `nsh package --target ios` |
| **Web** | Browser (`stoa.chaxus.com`) | Tailored `nsh` Web Workbench (BYOK Cloud APIs + 5G Relay) + `/download` portal | `cd site && bun run build` |

## Documentation & Changelogs

- Live Web Workbench & Download Portal: [stoa.chaxus.com](https://stoa.chaxus.com) · [stoa.chaxus.com/download](https://stoa.chaxus.com/download)
- Self-hosted 5G WebSocket Hibernation Relay guide: [`relay/README.md`](relay/README.md)
- Repository engineering & security invariants: [`AGENTS.md`](AGENTS.md)
- Chronological architecture notes & verification logs: [`changelogs/README.md`](changelogs/README.md)

## License

[MIT](LICENSE) © 2026 chaxus
