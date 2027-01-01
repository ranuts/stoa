<p align="center">
  <img src="apps/stoa/assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center">
  <a href="https://stoa.chaxus.com">Web Workbench</a> ·
  <a href="https://stoa.chaxus.com/download">Download</a> ·
  <a href="https://github.com/ranuts/stoa/releases/latest">Releases</a> ·
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

**A local-first, native cross-platform AI engineering workbench** built with [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) and [`llama.cpp`](https://github.com/ggml-org/llama.cpp) — running natively across **macOS, Windows, Linux, Android, and iOS** (zero Electron), plus a zero-install **Web Workbench** at **[stoa.chaxus.com](https://stoa.chaxus.com)**.

### What Stoa Is

Stoa is one calm, fast, privacy-first workspace for all your AI compute and coding agents — on your computer and from your phone:

1. **One Control Plane for Local Models, Official CLIs & Cloud APIs**: Run local `llama.cpp` / Apple MLX models out of the box (down to 8 GB Macs, with `32K Q8` KV cache, `N-gram` speculative decoding, and SSD KV persistence), host your already-signed-in official CLIs (**Claude Code**, **Codex**, **Antigravity**) while respecting each CLI's own permission mode and live models, or route across multi-provider Cloud APIs with visual failover and an OpenAI/Anthropic local gateway (`:11435`).
2. **Sandboxed Parallel Coding Workbench**: Run up to 3 conversations side by side; concurrent tasks in the same Git repo automatically isolate into separate working copies so you can inspect per-file diffs, leave inline review comments, undo, commit, or merge back safely under OS sandboxes (macOS **Seatbelt**, Linux **bubblewrap**) and fine-grained HITL approvals.
3. **True Mobile Companion & Lock-Screen Remote Desktop**: Pair one phone with multiple computers over direct LAN Wi-Fi or a self-hosted zero-idle Cloudflare Durable Objects relay (end-to-end encrypted). Review diffs, comment on lines, undo/commit/merge, approve high-risk tool calls, capture photos or live speech-to-text, and even view/unlock a locked Mac screen via verified RFB 3.8.
4. **Native Footprint + Zero-Install Web App**: Slim native installers (~14 MB, AppKit / Win32 / GTK4 / Android / UIKit + Rust runtime with pre-bundled `nsh-extra` capabilities and signed `.nshpkg` OTA updates) alongside a standalone browser workbench at **[stoa.chaxus.com](https://stoa.chaxus.com)** (`BYOK`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png" />
    <img src="docs/screenshot-light.png" alt="Stoa Native Local LLM Workbench" width="880" />
  </picture>
</p>

## Quick Start

> **Downloads are not public yet.** This repository is private, so the one-line installer does not work, and only people with access can open the release links. The web app works for everybody.

### Web Workbench — Zero Install

- **Try instantly in browser**: Open **[stoa.chaxus.com](https://stoa.chaxus.com)** — stream an interactive preview immediately with zero sign-up, or bring your own Cloud API key (OpenRouter / OpenAI / Anthropic / Gemini / DeepSeek).
- **Apps page**: Visit **[stoa.chaxus.com/download](https://stoa.chaxus.com/download)** (also serves [`/llms.txt`](https://stoa.chaxus.com/llms.txt) and [`/releases.json`](https://stoa.chaxus.com/releases.json) for AI agents). It links to the downloads once they are public.

### macOS (Apple Silicon) — Slim Native Bundle

> **Slim ~14 MB native macOS bundle (`Stoa.app`)** with automatic 1-click on-demand `llama-server` install — or instant reuse of existing Homebrew `llama.cpp`, Ollama, LM Studio, or HuggingFace GGUF caches. The on-demand engine is a pinned `llama.cpp` build, used only when its SHA-256 matches the one in the app.

**Option 1 — One-line install (recommended)**

```bash
curl -fsSL https://raw.githubusercontent.com/ranuts/stoa/main/scripts/install.sh | bash
```

The script checks the DMG against the SHA-256 published with the release, and keeps your current app until the new one is in place.

**Option 2 — Direct DMG Download**

1. Download **`Stoa-macos.dmg`** from [GitHub Releases](https://github.com/ranuts/stoa/releases/latest) and drag **`Stoa.app`** into **`Applications`**.
2. Stoa is ad-hoc signed, not notarized by Apple, so macOS refuses to open it at first. To allow it, run once:
   ```bash
   xattr -cr /Applications/Stoa.app
   ```
   This removes the quarantine mark, so macOS skips its Gatekeeper check for this app: Apple has not scanned the build, and you trust this repository instead. The one-line installer does the same.

### Windows & Linux (x64)

Starting with **v0.1.6**, [GitHub Releases](https://github.com/ranuts/stoa/releases/latest) publishes slim desktop packages for Windows and Linux alongside macOS (you can also build locally from source — see [Development](#development)):

- **Windows**: Download **`Stoa-windows-x64.zip`** (or run `pwsh scripts/package-windows.ps1`), unzip it, and launch **`Stoa.exe`**.
- **Linux**: Download **`Stoa-linux-x64.tar.gz`** (or run `bash scripts/package.sh linux`), extract (`tar -xzf Stoa-linux-x64.tar.gz`), and run `./Stoa/Stoa`.

### Android & iOS (Mobile Companion + Native Voice/Camera/Share + Remote Desktop)

- **Android**: Download **`Stoa-android.apk`** from [GitHub Releases](https://github.com/ranuts/stoa/releases/latest) (or build locally with `cd apps/stoa && nsh package --target android --abi arm64-v8a`). Starting with **v0.1.6**, `nsh-extra` native modules (`speech`, `camera`, `photos`, `share`, `push`) are pre-bundled into the APK so future features ship via signed `.nshpkg` OTA hot-updates without reinstalling.
- **iOS**: There is no download. Build it from source on macOS with Xcode via `cd apps/stoa && nsh run --target ios`.
- **Pair with Desktop**:
  1. On Desktop Stoa, open **Settings → Phone & API** and turn on **Allow phone connection**. It is off by default, and the gateway then listens on this computer only. The gateway needs Bun or Node; if the computer has neither, Stoa can install it for you.
  2. Scan the QR code with your phone, or click **Copy Pair Link** and tap **Paste from Clipboard & Connect** on the **Computer** page, opened from the menu in Mobile Stoa. This works on the same Wi-Fi and through your [self-hosted relay](apps/relay/README.md).
  3. On the same Wi-Fi you can also enter the computer's IP and the 6-digit code. That code exchange is plain HTTP on the local network, so use the QR code or link on Wi-Fi you do not trust.
- **After pairing**: phone commands and desktop state are end-to-end encrypted. Removing a phone renews the credentials, so every other phone must pair again. A phone cannot switch the desktop to Auto mode.
- **Screen control**: a phone can control this computer's mouse and keyboard only after you allow it on the desktop, in **Settings → Phone & API**. It is off by default.
- **Upgrading**: update the relay, desktop and phone together. If a phone cannot connect afterwards, pair it again.

## Highlights

- **Web Workbench (`stoa.chaxus.com`) & Monochrome Editorial Download Site (`apps/site/`)**
  - **Instant Browser Workbench (`/`)**: Pure Web-Native Stoa Workbench (`apps/site/src/web-app.ts`) with browser `Storage` persistence, BYOK Cloud-API direct SSE, OpenRouter OAuth, and links to the desktop app.
  - **Agent- & SEO-Ready Download Route (`/download`)**: Built with `ranui`, `@alixex/ranview`, and `ranuts` on Cloudflare Workers Static Assets — zero-JS SSR HTML, `SoftwareApplication` & `FAQPage` JSON-LD, Light/Dark screenshots, plus machine-readable `/llms.txt` and `/releases.json`.
- **Mobile Companion, Code Review & Lock-Screen Remote Desktop**
  - **Mobile-Native UX & `nsh-extra` Capabilities**: 2-path first-run onboarding (Pair Desktop vs Cloud API), real-time streaming speech-to-text with live preview and one-tap send, direct camera capture from the `+` menu, native OS Share Sheet for messages & thread export, and lock-screen push alerts.
  - **Full Remote Coding Loop**: Inspect the result card of every reply on your phone, open per-file diffs, add inline review comments, undo individual files, commit or open a PR, merge/discard Git working copies, switch active folders, and continue sessions from your terminal.
  - **Multi-Desktop Management & Zero-Idle-Cost Relay (`apps/relay/`)**: Pair one phone with multiple computers via hostname-tagged `stoa://pair` links over LAN Wi-Fi or your self-hosted Cloudflare Workers + Durable Objects **WebSocket Hibernation** relay (`RELAY_SECRET` required; end-to-end encrypted payloads; macOS `caffeinate` keeps the bridge alive while the display sleeps).
  - **Interactive Remote Desktop & macOS Lock-Screen Unlock**: Open a live on-demand view of your Mac screen right inside Mobile Stoa — including locked screens via verified root macOS Screen Sharing (RFB 3.8 with Apple DH & static-frame zero-copy skipping). Once screen control is enabled on desktop (off by default), tap to click/double-click/right-click, scroll, and send CJK/English text, masked passwords, and shortcuts (`⏎`, `Esc`, `Tab`, `⌫`, `⌘C`, `⌘V`, `⌘Z`, arrows).
- **Local AI Gateway (`:11435`), Official CLI Backends & Compliant Failover Pool**
  - Exposes both **OpenAI (`/v1/chat/completions`)** and **Anthropic (`/v1/messages`)** protocols with 1-click **Claude Code** launch command copy, `Bearer` / `x-api-key` auth, and strict origin/host guards.
  - Built-in **1-click Localhost Scanner** (`Ollama` / `LM Studio` / `LiteLLM` / `Magpie`), official **OpenRouter OAuth PKCE** 1-click sign-in, compliant **Official CLI subprocess backends** (`cli://claude`, `cli://codex`, `cli://agy`), and a visual **Failover Chain** with per-provider cooldown & daily usage tracking.
- **Max-Performance Local Inference (`llama.cpp` + Apple MLX)**
  - Defaults to `32K Q8` KV cache, Flash Attention, full GPU offload, `N-gram` speculative decoding (plus `Draft` / native `MTP`), `--cpu-moe` offload for Sparse MoE models, in-app **HuggingFace GGUF Hub** search, resumable downloads, live RSS RAM monitor, Hardware Fit Guard, and seamless menu-bar auto-unload/auto-wake.
- **Full-Window Settings, Multi-MCP Directory & One-Click Connectors**
  - Claude Desktop / Linear-style **Full-Window Settings View** (`⌘F` global search across `General`, `Assistant`, `Models`, `Integrations`, `Phone & API`, `Privacy & access`, and `Engine & storage`).
  - Searchable **Connectors & Multi-MCP Directory** (`mcp.json` HTTP + Stdio) with 1-click **Google Chrome (`chrome-devtools-mcp`)**, **Google Gmail OAuth**, **GitHub**, **Context7 Docs**, and optional Cloud Search API (Tavily / Brave).
- **Parallel Sandboxed Agent Harness & Workbench Craft**
  - Run up to **3 conversations concurrently** — a second conversation in the same Git project automatically receives an isolated **Git working copy** that you can review, commit, merge back, or discard without disturbing uncommitted work.
  - Bind any local folder (`⌘O`) for the **Right Workspace & Artifacts Dock** (`Files | Artifact | Changes` with inline line comments and 1-click Undo), parallel read-only workspace search (`glob_files` / `search_workspace`), autonomous loop (up to 40 steps on cloud models, 8 on local ones) with `RepeatCallGuard`, `ask_user`, diff preview and three permission modes, workspace-write shell sandbox (**Seatbelt** on macOS with case-insensitive APFS rules and network-bind denial, **bubblewrap** on Linux with PID namespace isolation when `/usr/bin/bwrap` is installed; elsewhere every shell command requires approval, even in Auto mode), balanced-lexer nested `$(...)` / heredoc HITL checks, per-file sensitive-path approvals (`.env`, `.ssh`, keychains), and centralized outbound Cloud secret masking (including cleartext `reasoning_details`).
  - **Where credentials are kept**: macOS Keychain, Linux Secret Service (`secret-tool`), or a file encrypted for your Windows account (DPAPI). The phone apps use the app's own storage, not the system keychain. The Web Workbench uses the browser's `localStorage`, or `sessionStorage` if you choose to forget keys when the tab closes.
  - Unified collapsible **Turn Process** timeline, zero-regex `ranlexer` AST Markdown/LaTeX/diff rendering, side-by-side **`/compare` Arena**, offline **`/voice` dictation**, **Scheduled Tasks**, persistent **Memory**, `⌘K` Command & Fuzzy Search Palette, and bilingual `EN / 简体中文` UI.

## Keyboard Shortcuts (macOS)

| Shortcut | Action |
| --- | --- |
| `⌘K` | Open Command & Full-Text Search Palette |
| `⌘N` | New Conversation |
| `⌃Tab` / `⌃⇧Tab` | Next / Previous Conversation |
| `⌘/` | Show All Shortcuts |
| `⌘O` | Bind Local Workspace Folder |
| `⌘\` | Toggle Sidebar |
| `⌘⇧M` | Open Models |
| `⌘,` | Open Full-Window Settings (`⌘F` to search inside Settings) |
| `⌘T` | Toggle Deep Thinking |
| `⌘⇧W` | Toggle Live Web Search |
| `⌘⇧K` | Global Floating Quick Ask |
| `Esc` | Dismiss Overlay / Stop Generation |

## Monorepo Architecture

Stoa is organized as a **Bun Workspace monorepo** with clean boundaries between deployable apps (`apps/*`) and runtime-agnostic packages (`packages/*`):

| Workspace | Path & Docs | Responsibility |
| --- | --- | --- |
| **`@stoa/core`** | [`packages/core/README.md`](packages/core/README.md) | Zero-dependency shared domain types, outbound secret masking (`maskSecretsForCloud`), and context-overflow classifier |
| **`@stoa/inference`** | [`packages/inference/README.md`](packages/inference/README.md) | Runtime-agnostic local & cloud inference control plane (model catalog, RAM fit math, `llama.cpp`/`MLX`/`fermion` drivers, hardware auto-tuner, router, streaming client, KV slot manager, repetition loop guard) |
| **`@stoa/eval`** | [`packages/eval/README.md`](packages/eval/README.md) | Two-layer `System ⇄ Eval` suite (`bench:local` Golden Eval v1, `eval:harness` deterministic harness checks, `eval:traces` dashboard) |
| **`@stoa/app`** | [`apps/stoa/README.md`](apps/stoa/README.md) | Native 5-platform `nsh` client (macOS, Windows, Linux, iOS, Android) with sandboxed Agent Harness & native UI |
| **`stoa-gateway`** | [`apps/gateway/README.md`](apps/gateway/README.md) | Embedded localhost OpenAI / Anthropic / MCP / Mobile Companion gateway |
| **`stoa-relay`** | [`apps/relay/README.md`](apps/relay/README.md) | Self-hostable Cloudflare Durable Objects 5G WebSocket Hibernation relay |
| **`stoa-web`** | [`apps/site/README.md`](apps/site/README.md) | Static homepage & download portal (`stoa.chaxus.com`) |
| **`stoa-ota`** | [`apps/ota/README.md`](apps/ota/README.md) | Dedicated Cloudflare Worker serving signed `.nshpkg` OTA updates & delta patches |

## Development

100% **Bun + TypeScript** with [Longbridge NSH CLI](https://nsh.dev/docs/installation) **0.12.0 or newer** (`brew install longbridge/tap/nsh`, check with `nsh --version`), a Rust stable toolchain (`>= 1.97`, used by `nsh-extra`), and optional `llama.cpp` (`brew install llama.cpp`):

```bash
bun install
bun run verify:all
bun run dev
```

To check that every file in the model catalog can still be downloaded (needs the network, not part of `verify:all`):

```bash
bun run check:models
```

To build or preview the unified Web Workbench + `/download` site (`stoa.chaxus.com`):

```bash
cd apps/site && bun install && bun run build
```

## Multi-Platform Support & Packaging

Built once on [Longbridge NSH](https://github.com/longbridge/nsh), Stoa targets 5 native platforms. The web app is a separate, smaller app:

| Platform | UI Backend | Engine / Bridge | Packaging Command |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | Slim bundle (`~14 MB` DMG) + 1-click on-demand `llama-server` / MLX / local cache reuse | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | On-demand `llama-server.exe`, or embedded with `-Standalone` (`Stoa-windows-x64.zip`) | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | On-demand `llama-server`, or embedded with `--standalone` (`Stoa-linux-x64.tar.gz`) | `bash scripts/package.sh linux` |
| **Android** | Native Android Views | Mobile Companion 2.0 + Remote Screen (LAN Wi-Fi / Relay) + Cloud APIs | `cd apps/stoa && nsh package --target android` |
| **iOS** | UIKit / CoreText | Mobile Companion 2.0 + Remote Screen (LAN Wi-Fi / Relay) + Cloud APIs | `cd apps/stoa && nsh package --target ios` |
| **Web** | Browser (`stoa.chaxus.com`) | Separate browser app (BYOK Cloud APIs) + `/download` page, both in `apps/site/` | `cd apps/site && bun run build` |

## Documentation & Changelogs

- Live Web Workbench & apps page: [stoa.chaxus.com](https://stoa.chaxus.com) · [stoa.chaxus.com/download](https://stoa.chaxus.com/download)
- Self-hosted WebSocket Hibernation Relay guide: [`apps/relay/README.md`](apps/relay/README.md)
- Repository engineering & security invariants: [`AGENTS.md`](AGENTS.md)
- Chronological architecture notes & verification logs: [`changelogs/README.md`](changelogs/README.md)

## License

[MIT](LICENSE) © 2026 chaxus
