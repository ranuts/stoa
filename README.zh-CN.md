<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center">
  <a href="https://stoa.chaxus.com">Web 工作台</a> ·
  <a href="https://stoa.chaxus.com/download">下载页</a> ·
  <a href="https://github.com/chaxus/stoa/releases/latest">Releases</a> ·
  <a href="README.md">English</a> | 简体中文
</p>

基于 [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) 与 [`llama.cpp`](https://github.com/ggml-org/llama.cpp) 构建的原生跨平台本地大模型与 Agent 工作台，一套代码原生覆盖 **macOS、Windows、Linux、iOS、Android** 五端，并提供即开即用的 **Web 工作台** **[stoa.chaxus.com](https://stoa.chaxus.com)**。

Stoa 围绕四大核心体验打造：**极致轻量的原生客户端**（AppKit / Win32 / GTK4 / UIKit / Android + Rust 运行时，约 14 MB 精简安装包 + 一键按需安装 `llama-server`，零 Electron 内存税）、**开箱拉满的本地推理性能**（`32K Q8` KV 量化、`N-gram` 投机解码、SSD KV 持久化、无感自动启停）、**手机端远程控制多台桌面端 & 实时远程桌面**（局域网直连或自托管 Cloudflare Workers 5G 休眠中继，手机随时发消息、审批高危工具调用、一键切换多台电脑并实时触控 Mac 屏幕），以及**零安装的浏览器工作台**（自带云端 API Key）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png" />
    <img src="docs/screenshot-light.png" alt="Stoa 原生本地大模型工作台" width="880" />
  </picture>
</p>

## 快速开始

### Web 工作台 — 免安装直接体验

- **浏览器即开即用**：访问 **[stoa.chaxus.com](https://stoa.chaxus.com)** —— 无需登录即可直接流式体验交互演示，也可配置自己的云端 API Key（OpenRouter / OpenAI / Anthropic / Gemini / DeepSeek）。
- **全平台下载门户**：访问 **[stoa.chaxus.com/download](https://stoa.chaxus.com/download)**（同时提供面向 AI Agent 与自动化工具的 [`/llms.txt`](https://stoa.chaxus.com/llms.txt) 与 [`/releases.json`](https://stoa.chaxus.com/releases.json)）。

### macOS（Apple Silicon）— 精简原生包

> **约 14 MB 精简原生安装包（`Stoa.app`）**，首次使用本地推理时支持一键按需安装 `llama-server`，并自动复用本机已有的 Homebrew `llama.cpp`、Ollama、LM Studio 或 HuggingFace GGUF 缓存。按需安装的引擎是固定版本的 `llama.cpp`，SHA-256 与应用内记录一致才会使用。

**方式一：终端一行命令一键安装（推荐）**

```bash
curl -fsSL https://raw.githubusercontent.com/chaxus/stoa/main/scripts/install.sh | bash
```

脚本会用 Release 公布的 SHA-256 校验 DMG；新版本就位之前，不会删除你现在的应用。

**方式二：直接下载 DMG 安装包**

1. 前往 [stoa.chaxus.com/download](https://stoa.chaxus.com/download) 或 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-macos.dmg`**，将 **`Stoa.app`** 拖入 **`Applications（应用程序）`**；
2. Stoa 只有 ad-hoc 签名，没有经过 Apple 公证，macOS 首次会拒绝打开。执行一次以下命令即可放行：
   ```bash
   xattr -cr /Applications/Stoa.app
   ```
   这会去掉隔离标记，macOS 不再对这个应用做 Gatekeeper 检查：Apple 没有扫描过这个安装包，你信任的是本仓库。一行命令安装脚本也会做同样的事。

**方式三：Homebrew Cask 安装**

```bash
brew install --cask --no-quarantine https://raw.githubusercontent.com/chaxus/stoa/main/packaging/homebrew/stoa.rb
```

此方式需要较旧的 Homebrew：Homebrew 7 不再支持 `--no-quarantine`，也不能从 URL 安装 cask，请改用方式一或方式二。`--no-quarantine` 跳过的就是上面 `xattr` 命令所跳过的 Gatekeeper 检查。

### Windows & Linux（x64）

v0.1.5 及更早的 Release 没有 Windows 和 Linux 安装包。在 [Release](https://github.com/chaxus/stoa/releases/latest) 提供之前，请在对应系统上从源码构建（见[开发与运行](#开发与运行)）：

- **Windows**：执行 `pwsh scripts/package-windows.ps1`，生成 `.nsh/out/Stoa-windows-x64.zip`，解压后运行 **`Stoa.exe`**。
- **Linux**：执行 `bash scripts/package.sh linux`，生成 `.nsh/out/Stoa-linux-x64.tar.gz`，解压（`tar -xzf Stoa-linux-x64.tar.gz`）后运行 `./Stoa/Stoa`。

### Android & iOS（移动端伴侣 2.0 + 远程桌面）

- **Android**：前往 [stoa.chaxus.com/download](https://stoa.chaxus.com/download) 或 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-android.apk`**（或本地执行 `nsh package --target android`）。首次安装后支持通过 `.nshpkg` 自动热更新。
- **iOS**：在 macOS 上通过 Xcode 执行 `nsh run --target ios` 源码构建运行。
- **手机配对**：
  1. 在桌面端打开 **设置 → 手机与接口**，开启 **允许手机连接这台电脑**。此开关默认关闭，关闭时网关只监听本机。
  2. 用手机扫描二维码；或在桌面端复制配对链接，再到手机端 **远程** Tab 点击 **从剪贴板一键粘贴并连接**。同一 Wi-Fi 和[自托管中继](relay/README.md)都可以这样配对。
  3. 在同一 Wi-Fi 下，也可以输入电脑的 IP 和 6 位配对码。配对码的交换过程是局域网内的明文 HTTP，在不信任的 Wi-Fi 上请用二维码或链接。
- **配对之后**：手机指令和桌面状态都经过端到端加密。移除一台手机会更换凭证，其他手机都需要重新配对。手机不能把桌面端切换到自动模式。
- **升级**：中继、桌面端和手机端需要一起更新，然后重新配对。

## 核心能力

- **Web 工作台（`stoa.chaxus.com`）与 Monochrome Editorial 下载站（`site/`）**
  - **即开即用 Web 首页（`/`）**：纯 Web 原生 Stoa 工作台（`site/src/web-app.ts`），支持浏览器 `Storage` 持久化、自带 API Key 直连 SSE、OpenRouter OAuth，以及克制的原生客户端下载引导。
  - **面向 Agent 与 SEO 友好的下载页（`/download`）**：基于 `ranui` + `@alixex/ranview` + `ranuts` 构建并部署于 Cloudflare Workers Static Assets，提供零 JS 可读 SSR、完整 `SoftwareApplication` / `FAQPage` JSON-LD、亮暗双态产品截图，以及 `/llms.txt` 与 `/releases.json`。
- **移动端伴侣 2.0、多电脑一键切换 & 远程桌面操控**
  - **移动端原生体验升级**：首次启动双路径引导（配对桌面端 / 直连云端 API）、Master-Detail 偏好设置与底部抽屉弹层、3 步式网络配对向导，以及居中顶栏设备/模型胶囊。
  - **1 部手机管 N 台电脑**：桌面端配对链接自动携带机器名（`stoa://pair?name=...`），手机端可保存多台电脑（家里 Mac / 公司 MacBook / Linux 工作站）；点击手机顶部栏设备胶囊可按需探测在线状态并一键秒切目标电脑。
  - **零空闲成本的 5G 自托管中继（`relay/`）**：基于 Cloudflare Workers + Durable Objects **WebSocket Hibernation**（空闲 0 轮询请求、0 计费），必须设置 `RELAY_SECRET`：未设置时中继拒绝所有请求，密钥不对则直接返回 `403`。中继只转发密文，只能看到元数据（谁在连接、何时连接、消息大小和类型）；macOS 桌面端开启网关时自动通过 `caffeinate` 防止空闲休眠（允许熄屏省电，零额外系统权限）。
  - **内嵌远程桌面视图**：在手机端一键打开全屏 Mac 屏幕实时画面（仅打开时按需抓帧，关闭即停），支持**轻点左键、双击、长按右键**（带点击光圈反馈）、上下滚动，以及底部适配软键盘的中英文文本输入与常用快捷键胶囊（`⏎ / Esc / Tab / ⌫ / ⌘C / ⌘V / ⌘Z / 方向键`）。
- **本地 AI 网关（`:11435`）、官方 CLI 后端 & 合规多渠道容灾池**
  - 同时暴露 **OpenAI (`/v1/chat/completions`)** 与 **Anthropic (`/v1/messages`)** 协议，支持一键复制 **Claude Code** 启动命令、Bearer / `x-api-key` 鉴权与严格 Origin/Host 校验。
  - 内置**本机服务一键扫描**（`Ollama` / `LM Studio` / `LiteLLM` / `Magpie`）、官方 **OpenRouter OAuth PKCE** 一键登录、合规 **官方 CLI 子进程后端**（`cli://claude`、`cli://codex`、`cli://gemini`），以及可视化的多渠道 **Failover 优先级链**（自动冷却与用量统计）。
- **开箱拉满的本地推理性能（`llama.cpp` + Apple MLX）**
  - 默认 `32K Q8` KV 量化、Flash Attention、GPU 全卸载、`N-gram` 投机解码（可选 `Draft` / 原生 `MTP`）、稀疏 MoE `--cpu-moe` 分流、内置 **HuggingFace GGUF Hub** 搜索与断点续传下载、实时进程 RSS 显存监控、硬件适配守卫，以及菜单栏常驻自动休眠/唤醒。
- **全窗口偏好设置、多 MCP 目录与一键连接器**
  - 全窗口偏好设置视图（`⌘F` 全局检索，覆盖 `通用`、`助手与记忆`、`模型`、`连接与扩展`、`手机与接口`、`隐私与权限`、`引擎与存储`）。
  - 可搜索 **Connectors & Multi-MCP 目录**（`mcp.json` HTTP + Stdio），支持一键连接 **Google Chrome (`chrome-devtools-mcp`)**、**Google Gmail OAuth**、**GitHub**、**Context7 实时官方文档**，以及可选云端搜索 API（Tavily / Brave）。
- **沙箱化 L3–L4 Agent 引擎与工程级安全**
  - 绑定本地目录（`⌘O`）展开右侧统一停靠栏（`文件 | 产物 | 变更` + 一键撤销）、并行只读代码检索（`glob_files` / `search_workspace`）、最多 8 步自主工具循环（含 `RepeatCallGuard`、`ask_user`、Diff 预览与三档权限策略）、Shell 工作区写入沙箱（macOS 用 **Seatbelt**；Linux 在装有可用的 `/usr/bin/bwrap` 时用 **bubblewrap**；其他情况下没有沙箱限制 Shell 命令，因此每条都要你批准，自动模式也不例外）、逐级符号链接与敏感路径隔离（`.env` / `.ssh` / 凭证）以及云端出站密钥自动脱敏。
  - **凭证存放位置**：macOS 钥匙串、Linux Secret Service（`secret-tool`），或用 Windows 账户加密的文件（DPAPI）。手机端存放在应用自己的存储中，不是系统钥匙串。Web 工作台存放在浏览器 `localStorage`，也可选择关闭标签页即清除的 `sessionStorage`。
  - 统一可折叠思考与工具执行时间线、零正则 `ranlexer` AST Markdown/公式/Diff 渲染、双模型并排 **`/compare` 竞技场**、离线 **`/voice` 语音听写**、**定时任务**、跨会话 **长期记忆**、`⌘K` 命令与模糊搜索面板，以及完整中英双语界面。

## 常用快捷键（macOS）

| 快捷键 | 功能 |
| --- | --- |
| `⌘K` | 打开命令与全文搜索面板 |
| `⌘N` | 新建对话 |
| `⌃Tab` / `⌃⇧Tab` | 下一个 / 上一个对话 |
| `⌘/` | 查看所有快捷键 |
| `⌘O` | 绑定本地工作区目录 |
| `⌘\` | 展开 / 收起侧边栏 |
| `⌘⇧M` | 打开模型管理 |
| `⌘,` | 打开全窗口偏好设置（设置内 `⌘F` 全局搜索） |
| `⌘T` | 切换深度思考 |
| `⌘⇧W` | 切换实时联网搜索 |
| `⌘⇧K` | 全局悬浮快捷提问 |
| `Esc` | 关闭浮层 / 停止生成 |

## 开发与运行

全仓库基于 **Bun + TypeScript**，需安装 [NSH CLI](https://nsh.dev/docs/installation) **0.11.0 或更新版本**（`brew install longbridge/tap/nsh`，用 `nsh --version` 查看）与可选的 `llama.cpp`（`brew install llama.cpp`）：

```bash
bun install
bun scripts/verify-quality.ts
nsh check
nsh test
nsh run
```

构建或本地验证 Web 工作台与 `/download` 下载站（`stoa.chaxus.com`）：

```bash
cd site && bun install && bun run build
```

## 全平台适配与打包分发

基于 [Longbridge NSH](https://github.com/longbridge/nsh) 一套代码原生编译 5 端并支持 Web：

| 平台 | 渲染后端 | 推理引擎 / 远程桥接 | 打包命令 |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | 精简包（`~14 MB` DMG）+ 一键按需安装 `llama-server` / Apple MLX / 自动复用本机缓存 | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | 按需安装 `llama-server.exe`，或用 `-Standalone` 打入安装包（`Stoa-windows-x64.zip`） | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | 按需安装 `llama-server`，或用 `--standalone` 打入安装包（`Stoa-linux-x64.tar.gz`） | `bash scripts/package.sh linux` |
| **Android** | Native Android Views | 移动端伴侣 2.0 + 远程桌面（局域网 / 5G 中继）+ 云端 API | `nsh package --target android` |
| **iOS** | UIKit / CoreText | 移动端伴侣 2.0 + 远程桌面（局域网 / 5G 中继）+ 云端 API | `nsh package --target ios` |
| **Web** | 浏览器（`stoa.chaxus.com`） | 裁剪版 `nsh` Web 工作台（BYOK 云端 API）+ `/download` 下载页 | `cd site && bun run build` |

## 文档与变更日志

- 在线 Web 工作台与下载站：[stoa.chaxus.com](https://stoa.chaxus.com) · [stoa.chaxus.com/download](https://stoa.chaxus.com/download)
- 自托管 5G WebSocket Hibernation 中继部署指南：[`relay/README.md`](relay/README.md)
- 仓库工程规范与安全不变量：[`AGENTS.md`](AGENTS.md)
- 完整架构演进与验证记录：[`changelogs/README.md`](changelogs/README.md)

## 开源协议

[MIT](LICENSE) © 2026 chaxus
