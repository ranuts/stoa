<p align="center">
  <img src="apps/stoa/assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center">
  <a href="https://stoa.chaxus.com">Web 工作台</a> ·
  <a href="https://stoa.chaxus.com/download">下载页</a> ·
  <a href="https://github.com/ranuts/stoa/releases/latest">Releases</a> ·
  <a href="README.md">English</a> | 简体中文
</p>

**本地优先、全端原生、桌手协同的个人 AI 工程工作台** —— 基于 [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) 与 [`llama.cpp`](https://github.com/ggml-org/llama.cpp) 构建，一套代码原生覆盖 **macOS、Windows、Linux、Android、iOS** 五端（零 Electron），并提供免安装的 **Web 工作台** **[stoa.chaxus.com](https://stoa.chaxus.com)**。

### 产品定位

Stoa 不是单一的本地模型聊天壳，而是一个**把本地推理、官方编程 CLI、云端模型与手机远程操控统一在同一工作台**的轻量原生客户端：

1. **统一调度你的全部 AI 算力与官方 CLI**：开箱即用的本地 `llama.cpp` / Apple MLX 推理（连 8 GB 内存电脑也能流畅运行，默认 `32K Q8` KV、`N-gram` 投机解码、SSD KV 持久化）；直接托管本机已登录的 **Claude Code**、**Codex**、**Antigravity (`agy`)** 官方 CLI（尊重各 CLI 自己的权限模式与实时模型列表）；同时提供多云端 API 可视化容灾池与本地 OpenAI/Anthropic 网关（`:11435`）。
2. **沙箱化并行编程工作台**：支持最多 **3 个对话并行运行**；同一 Git 仓库中的并发任务自动隔离到独立工作副本（Work Copy），审阅每文件 Diff、逐行评论、单文件撤销、提交或合并回主目录一气呵成；配合 macOS **Seatbelt** / Linux **bubblewrap** 沙箱、细粒度凭证审批与出站密钥自动脱敏。
3. **真正可干活的移动端伴侣与锁屏远程桌面**：1 部手机管理多台电脑，支持局域网直连或自托管 Cloudflare Workers 5G 休眠中继（全程端到端加密）。在手机上可直接看变更卡片、逐行审阅评论、撤销/提交/合并、审批高危工具调用、原生流式语音转写 / 相机拍照 / 系统分享，还能在 Mac 锁屏时通过 RFB 3.8 查看屏幕、输入密码解锁并操控。
4. **轻量原生底座 + 即开即用 Web 版**：约 14 MB 精简安装包（AppKit / Win32 / GTK4 / Android / UIKit + Rust 宿主，预打包 `nsh-extra` 原生能力并支持签名 `.nshpkg` OTA 热更新），另有零安装浏览器工作台 **[stoa.chaxus.com](https://stoa.chaxus.com)**（自带云端 API Key）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png" />
    <img src="docs/screenshot-light.png" alt="Stoa 原生本地大模型工作台" width="880" />
  </picture>
</p>

## 快速开始

> **安装包暂未公开。** 本仓库目前是私有的，一行命令安装脚本无法使用，Release 链接也只有获得权限的人能打开。网页版所有人都可以使用。

### Web 工作台 — 免安装直接体验

- **浏览器即开即用**：访问 **[stoa.chaxus.com](https://stoa.chaxus.com)** —— 无需登录即可直接流式体验交互演示，也可配置自己的云端 API Key（OpenRouter / OpenAI / Anthropic / Gemini / DeepSeek）。
- **应用介绍页**：访问 **[stoa.chaxus.com/download](https://stoa.chaxus.com/download)**（同时提供面向 AI Agent 的 [`/llms.txt`](https://stoa.chaxus.com/llms.txt) 与 [`/releases.json`](https://stoa.chaxus.com/releases.json)）。安装包公开后，这里会提供下载链接。

### macOS（Apple Silicon）— 精简原生包

> **约 14 MB 精简原生安装包（`Stoa.app`）**，首次使用本地推理时支持一键按需安装 `llama-server`，并自动复用本机已有的 Homebrew `llama.cpp`、Ollama、LM Studio 或 HuggingFace GGUF 缓存。按需安装的引擎是固定版本的 `llama.cpp`，SHA-256 与应用内记录一致才会使用。

**方式一：终端一行命令一键安装（推荐）**

```bash
curl -fsSL https://raw.githubusercontent.com/ranuts/stoa/main/scripts/install.sh | bash
```

脚本会用 Release 公布的 SHA-256 校验 DMG；新版本就位之前，不会删除你现在的应用。

**方式二：直接下载 DMG 安装包**

1. 前往 [GitHub Releases](https://github.com/ranuts/stoa/releases/latest) 下载 **`Stoa-macos.dmg`**，将 **`Stoa.app`** 拖入 **`Applications（应用程序）`**；
2. Stoa 只有 ad-hoc 签名，没有经过 Apple 公证，macOS 首次会拒绝打开。执行一次以下命令即可放行：
   ```bash
   xattr -cr /Applications/Stoa.app
   ```
   这会去掉隔离标记，macOS 不再对这个应用做 Gatekeeper 检查：Apple 没有扫描过这个安装包，你信任的是本仓库。一行命令安装脚本也会做同样的事。

### Windows & Linux（x64）

从 **v0.1.6** 起，[GitHub Releases](https://github.com/ranuts/stoa/releases/latest) 同步提供 Windows 与 Linux 精简安装包（也可以在对应系统上从源码构建，见[开发与运行](#开发与运行)）：

- **Windows**：下载 **`Stoa-windows-x64.zip`**（或执行 `pwsh scripts/package-windows.ps1`），解压后运行 **`Stoa.exe`**。
- **Linux**：下载 **`Stoa-linux-x64.tar.gz`**（或执行 `bash scripts/package.sh linux`），解压（`tar -xzf Stoa-linux-x64.tar.gz`）后运行 `./Stoa/Stoa`。

### Android & iOS（移动端伴侣 + 原生语音/拍照/分享 + 远程桌面）

- **Android**：前往 [GitHub Releases](https://github.com/ranuts/stoa/releases/latest) 下载 **`Stoa-android.apk`**（或本地执行 `cd apps/stoa && nsh package --target android --abi arm64-v8a`）。从 **v0.1.6** 起，APK 已预打包 `nsh-extra` 全部 5 项常用原生能力（`speech` / `camera` / `photos` / `share` / `push`），后续功能更新直接通过签名 `.nshpkg` OTA 热更新即可，无需重装 APK。
- **iOS**：没有安装包，需要在 macOS 上用 Xcode 从源码构建：`cd apps/stoa && nsh run --target ios`。
- **手机配对**：
  1. 在桌面端打开 **设置 → 手机与接口**，开启 **允许手机连接这台电脑**。此开关默认关闭，关闭时网关只监听本机。网关需要 Bun 或 Node；电脑上都没有时，可以在 Stoa 里直接安装。
  2. 用手机扫描二维码；或在桌面端复制配对链接，再在手机端打开菜单里的 **电脑** 页面，点击 **从剪贴板一键粘贴并连接**。同一 Wi-Fi 和[自托管中继](apps/relay/README.md)都可以这样配对。
  3. 在同一 Wi-Fi 下，也可以输入电脑的 IP 和 6 位配对码。配对码的交换过程是局域网内的明文 HTTP，在不信任的 Wi-Fi 上请用二维码或链接。
- **配对之后**：手机指令和桌面状态都经过端到端加密。移除一台手机会更换凭证，其他手机都需要重新配对。手机不能把桌面端切换到自动模式。
- **屏幕控制**：只有在桌面端 **设置 → 手机与接口** 里允许之后，手机才能控制这台电脑的鼠标和键盘。默认关闭。
- **升级**：中继、桌面端和手机端需要一起更新。如果更新后手机无法连接，请重新配对。

## 核心能力

- **Web 工作台（`stoa.chaxus.com`）与 Monochrome Editorial 下载站（`apps/site/`）**
  - **即开即用 Web 首页（`/`）**：纯 Web 原生 Stoa 工作台（`apps/site/src/web-app.ts`），支持浏览器 `Storage` 持久化、自带 API Key 直连 SSE、OpenRouter OAuth，以及桌面端应用的介绍链接。
  - **面向 Agent 与 SEO 友好的下载页（`/download`）**：基于 `ranui` + `@alixex/ranview` + `ranuts` 构建并部署于 Cloudflare Workers Static Assets，提供零 JS 可读 SSR、完整 `SoftwareApplication` / `FAQPage` JSON-LD、亮暗双态产品截图，以及 `/llms.txt` 与 `/releases.json`。
- **移动端伴侣、代码审阅闭环与锁屏远程桌面**
  - **移动端原生体验与 `nsh-extra` 能力**：双路径首次引导（配对桌面端 / 直连云端 API）、原生流式语音转文字（实时字幕预览、会话中切换语种、一键插入或直接发送）、`+` 菜单一键调起相机拍照、消息长按与整段对话导出直连系统分享面板，以及锁屏推送提醒。
  - **手机端完整代码工作流**：每轮回复直接呈现变更卡片，可在手机上展开每文件 Diff、逐行添加评审意见、单文件撤销、提交 Commit 或开 PR、合并/丢弃 Git 独立副本、切换工作目录，并支持在终端中继续对话。
  - **1 部手机管 N 台电脑 & 零空闲成本 5G 中继（`apps/relay/`）**：配对链接自动携带机器名（`stoa://pair?name=...`），局域网直连或经由自托管 Cloudflare Workers + Durable Objects **WebSocket Hibernation** 中继（必须配置 `RELAY_SECRET`，全程端到端加密，macOS 自动通过 `caffeinate` 保持熄屏不断连）。
  - **内嵌远程桌面与 macOS 锁屏解锁**：在手机端按需打开 Mac 屏幕实时画面；支持在 Mac 锁屏时经由校验后的本机 root Screen Sharing（RFB 3.8 + Apple DH + 静态帧零拷贝跳过）查看画面、密码模式解锁与远程操控（在桌面端允许后支持轻点、双击、长按右键、滚动、中英文输入及快捷键胶囊）。
- **本地 AI 网关（`:11435`）、官方 CLI 后端 & 合规多渠道容灾池**
  - 同时暴露 **OpenAI (`/v1/chat/completions`)** 与 **Anthropic (`/v1/messages`)** 协议，支持一键复制 **Claude Code** 启动命令、Bearer / `x-api-key` 鉴权与严格 Origin/Host 校验。
  - 内置**本机服务一键扫描**（`Ollama` / `LM Studio` / `LiteLLM` / `Magpie`）、官方 **OpenRouter OAuth PKCE** 一键登录、合规 **官方 CLI 子进程后端**（`cli://claude`、`cli://codex`、`cli://agy`），以及可视化的多渠道 **Failover 优先级链**（自动冷却与用量统计）。
- **开箱拉满的本地推理性能（`llama.cpp` + Apple MLX）**
  - 默认 `32K Q8` KV 量化、Flash Attention、GPU 全卸载、`N-gram` 投机解码（可选 `Draft` / 原生 `MTP`）、稀疏 MoE `--cpu-moe` 分流、内置 **HuggingFace GGUF Hub** 搜索与断点续传下载、实时进程 RSS 显存监控、硬件适配守卫，以及菜单栏常驻自动休眠/唤醒。
- **全窗口偏好设置、多 MCP 目录与一键连接器**
  - 全窗口偏好设置视图（`⌘F` 全局检索，覆盖 `通用`、`助手与记忆`、`模型`、`连接与扩展`、`手机与接口`、`隐私与权限`、`引擎与存储`）。
  - 可搜索 **Connectors & Multi-MCP 目录**（`mcp.json` HTTP + Stdio），支持一键连接 **Google Chrome (`chrome-devtools-mcp`)**、**Google Gmail OAuth**、**GitHub**、**Context7 实时官方文档**，以及可选云端搜索 API（Tavily / Brave）。
- **并行沙箱化 Agent 引擎与工程级安全**
  - 最多支持 **3 个对话并发执行**；同一 Git 项目中开启第二个对话时自动分配独立 **Git 工作副本（Work Copy）**，审阅、提交、合并或丢弃互不干扰。
  - 绑定本地目录（`⌘O`）展开右侧统一停靠栏（`文件 | 产物 | 变更` + 行内评审评论与一键撤销）、并行只读代码检索（`glob_files` / `search_workspace`）、自主工具循环（云端模型最多 40 步，本地模型 8 步；含 `RepeatCallGuard`、`ask_user`、Diff 预览与三档权限策略）、Shell 工作区写入沙箱（macOS **Seatbelt** 含 APFS 大小写无关匹配与禁止端口绑定；Linux 装有 `/usr/bin/bwrap` 时启用 **bubblewrap** + PID 隔离；无沙箱环境每条命令均需审批）、嵌套 `$(...)` 与 heredoc 词法级高危校验、按文件粒度的敏感路径审批（`.env` / `.ssh` / 凭证）以及云端出站密钥脱敏（含明文 `reasoning_details`）。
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

## Monorepo 架构

Stoa 采用标准 **Bun Workspace Monorepo** 结构，按「独立可部署应用（`apps/*`）」与「零运行时依赖纯包（`packages/*`）」严格划分边界：

| Workspace | 路径与文档 | 核心职责 |
| --- | --- | --- |
| **`@stoa/core`** | [`packages/core/README.md`](packages/core/README.md) | 零依赖公共领域类型、出站密钥脱敏（`maskSecretsForCloud`）与上下文溢出识别 |
| **`@stoa/inference`** | [`packages/inference/README.md`](packages/inference/README.md) | 与运行时无关的推理控制面（模型目录、内存估算、`llama.cpp`/`MLX`/`fermion` 驱动、硬件自调优、路由、流式客户端、KV 槽位、复读熔断） |
| **`@stoa/eval`** | [`packages/eval/README.md`](packages/eval/README.md) | 两层 `System ⇄ Eval` 评测套件（`bench:local`、`eval:harness`、`eval:traces` 看板） |
| **`@stoa/app`** | [`apps/stoa/README.md`](apps/stoa/README.md) | 五端原生 `nsh` 客户端（macOS / Windows / Linux / iOS / Android）与沙箱化 Agent Harness |
| **`stoa-gateway`** | [`apps/gateway/README.md`](apps/gateway/README.md) | 嵌入式本机 OpenAI / Anthropic / MCP / 移动伴侣网关 |
| **`stoa-relay`** | [`apps/relay/README.md`](apps/relay/README.md) | 可自托管的 Cloudflare Durable Objects 5G WebSocket Hibernation 中继 |
| **`stoa-web`** | [`apps/site/README.md`](apps/site/README.md) | 静态官网与下载门户（`stoa.chaxus.com`） |
| **`stoa-ota`** | [`apps/ota/README.md`](apps/ota/README.md) | 独立的 Cloudflare Worker OTA 签名更新与增量补丁分发服务 |

## 开发与运行

全仓库基于 **Bun + TypeScript**，需安装 [NSH CLI](https://nsh.dev/docs/installation) **0.12.0 或更新版本**（`brew install longbridge/tap/nsh`，用 `nsh --version` 查看）、Rust `stable` 工具链（`>= 1.97`，用于编译 `nsh-extra`）与可选的 `llama.cpp`（`brew install llama.cpp`）：

```bash
bun install
bun run verify:all
bun run dev
```

检查模型目录里的文件是否都还能下载（需要联网，不在 `verify:all` 里）：

```bash
bun run check:models
```

构建或本地验证 Web 工作台与 `/download` 下载站（`stoa.chaxus.com`）：

```bash
cd apps/site && bun install && bun run build
```

## 全平台适配与打包分发

基于 [Longbridge NSH](https://github.com/longbridge/nsh) 一套代码原生编译 5 端。网页版是另一个功能较少的独立应用：

| 平台 | 渲染后端 | 推理引擎 / 远程桥接 | 打包命令 |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | 精简包（`~14 MB` DMG）+ 一键按需安装 `llama-server` / Apple MLX / 自动复用本机缓存 | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | 按需安装 `llama-server.exe`，或用 `-Standalone` 打入安装包（`Stoa-windows-x64.zip`） | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | 按需安装 `llama-server`，或用 `--standalone` 打入安装包（`Stoa-linux-x64.tar.gz`） | `bash scripts/package.sh linux` |
| **Android** | Native Android Views | 移动端伴侣 2.0 + 远程桌面（局域网 / 5G 中继）+ 云端 API | `cd apps/stoa && nsh package --target android` |
| **iOS** | UIKit / CoreText | 移动端伴侣 2.0 + 远程桌面（局域网 / 5G 中继）+ 云端 API | `cd apps/stoa && nsh package --target ios` |
| **Web** | 浏览器（`stoa.chaxus.com`） | 独立的浏览器应用（BYOK 云端 API）+ `/download` 介绍页，都在 `apps/site/` | `cd apps/site && bun run build` |

## 文档与变更日志

- 在线 Web 工作台与应用介绍页：[stoa.chaxus.com](https://stoa.chaxus.com) · [stoa.chaxus.com/download](https://stoa.chaxus.com/download)
- 自托管 5G WebSocket Hibernation 中继部署指南：[`apps/relay/README.md`](apps/relay/README.md)
- 仓库工程规范与安全不变量：[`AGENTS.md`](AGENTS.md)
- 完整架构演进与验证记录：[`changelogs/README.md`](changelogs/README.md)

## 开源协议

[MIT](LICENSE) © 2026 chaxus
