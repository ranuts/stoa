<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center"><a href="README.md">English</a> | 简体中文</p>

基于 [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) 与 [`llama.cpp`](https://github.com/ggml-org/llama.cpp) 构建的原生跨平台本地大模型与 Agent 工作台，一套代码原生覆盖 **macOS、Windows、Linux、iOS 与 Android** 五端。

Stoa 围绕三大核心体验打造：**极致轻量的原生自包含桌面端**（AppKit / Win32 / GTK4 / UIKit / Android + Rust 运行时，内置 `llama-server` 与 Metal GPU 引擎，免装 Homebrew 与 `llama.cpp`、零 Electron 内存税）、**开箱拉满的本地推理性能**（`32K Q8` KV 量化、`N-gram` 投机解码、SSD KV 持久化、无感自动启停），以及**手机端远程控制多台桌面端 & 实时远程桌面**（局域网直连或自托管 Cloudflare Workers 5G 休眠中继，手机随时发消息、审批高危工具调用、一键切换多台电脑，并可直接查看和触控操作 Mac 屏幕）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/screenshot-light.png" />
    <img src="assets/screenshot-light.png" alt="Stoa 原生本地大模型工作台" width="880" />
  </picture>
</p>

## 快速开始

### macOS（Apple Silicon）— 开箱零依赖

> **`Stoa.app` 已内置完整推理引擎**（`llama-server` + Metal GPU / Accelerate / Apple Silicon CPU 全部动态库），**无需安装 Homebrew，也无需单独安装 `llama.cpp`**。首次打开只需下载 GGUF 模型权重（或自动复用本机已有的 Ollama / LM Studio / HuggingFace 缓存）。

**方式一：终端一行命令一键安装（推荐）**

```bash
curl -fsSL https://raw.githubusercontent.com/chaxus/stoa/main/scripts/install.sh | bash
```

**方式二：直接下载 DMG 安装包**

1. 前往 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-macos.dmg`**，将 **`Stoa.app`** 拖入 **`Applications（应用程序）`**；
2. 首次打开若系统提示未签名/无法验证开发者，执行一次即可：
   ```bash
   xattr -cr /Applications/Stoa.app
   ```

**方式三：Homebrew Cask 安装**

```bash
brew install --cask --no-quarantine https://raw.githubusercontent.com/chaxus/stoa/main/packaging/homebrew/stoa.rb
```

### Windows & Linux（x64）

- **Windows**：前往 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-windows-x64.zip`**，解压运行 **`Stoa.exe`**。
- **Linux**：下载 **`Stoa-linux-x64.tar.gz`**，执行 `tar -xzf Stoa-linux-x64.tar.gz -C stoa && ./stoa/Stoa`。

### Android & iOS（移动端伴侣 + 远程桌面）

- **Android**：前往 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-android.apk`**（或本地执行 `nsh package --target android`）。
- **iOS**：在 macOS 上通过 Xcode 执行 `nsh run --target ios`。
- **两步完成手机配对**：
  1. 在桌面端打开 **设置 → 隐私与访问 → Local AI Gateway**，点击 **启动**，再点 **复制配对链接**（默认零配置同 Wi-Fi 局域网直连；如需 5G 外网控制，可在设置中填写你自建的免费 Cloudflare Worker 中继地址，详见 [`relay/README.md`](relay/README.md)）。
  2. 在手机端打开 **设置 → 隐私与访问**，点击 **从剪贴板一键粘贴并连接** 即可。

## 核心能力

- **移动端远程执行、多电脑一键切换 & 远程桌面操控**
  - **1 部手机管 N 台电脑**：桌面端配对链接自动携带机器名（`stoa://pair?name=...`），手机端将多台电脑（家里 Mac / 公司 MacBook / Linux 工作站）加密存入系统 Keychain；点击手机顶部栏设备胶囊可按需探测在线状态并一键秒切目标电脑。
  - **零空闲成本的 5G 自托管中继（`relay/`）**：基于 Cloudflare Workers + Durable Objects **WebSocket Hibernation**（空闲 0 轮询请求、0 计费），支持边缘私钥 `RELAY_SECRET` 独占门禁（未授权请求直接返回 `403`）；macOS 桌面端开启网关时自动通过 `caffeinate` 防止空闲休眠（允许熄屏省电，零额外系统权限）。
  - **内嵌远程桌面视图**：在手机端一键打开全屏 Mac 屏幕实时画面（仅打开时按需抓帧，关闭即停），支持**轻点左键、双击、长按右键**（带点击光圈反馈）、上下滚动，以及底部适配软键盘的中英文文本输入与常用快捷键胶囊（`⏎ / Esc / Tab / ⌫ / ⌘C / ⌘V / ⌘Z / 方向键`）。
- **本地 AI 网关（`:11435`）、官方 CLI 后端 & 合规多渠道容灾池**
  - 同时暴露 **OpenAI (`/v1/chat/completions`)** 与 **Anthropic (`/v1/messages`)** 协议，支持一键复制 **Claude Code** 启动命令、Bearer / `x-api-key` 鉴权与严格 Origin/Host 校验。
  - 内置**本机服务一键扫描**（`Ollama` / `LM Studio` / `LiteLLM` / `Magpie`）、官方 **OpenRouter OAuth PKCE** 一键登录、合规 **官方 CLI 子进程后端**（`cli://claude`、`cli://codex`、`cli://gemini`），以及可视化的多渠道 **Failover 优先级链**（自动冷却与用量统计）。
- **开箱拉满的本地推理性能（`llama.cpp` + Apple MLX）**
  - 默认 `32K Q8` KV 量化、Flash Attention、GPU 全卸载、`N-gram` 投机解码（可选 `Draft` / 原生 `MTP`）、稀疏 MoE `--cpu-moe` 分流、内置 **HuggingFace GGUF Hub** 搜索与断点续传下载、实时进程 RSS 显存监控、硬件适配守卫，以及菜单栏常驻自动休眠/唤醒。
- **全窗口偏好设置、多 MCP 目录与一键连接器**
  - 全窗口偏好设置视图（`⌘F` 全局检索，6 大分区：`通用`、`助手`、`模型`、`连接器`、`隐私与访问`、`引擎与运行`）。
  - 可搜索 **Connectors & Multi-MCP 目录**（`mcp.json` HTTP + Stdio），支持一键连接 **Google Chrome (`chrome-devtools-mcp`)**、**Google Gmail OAuth**、**GitHub**、**Context7 实时官方文档**，以及可选云端搜索 API（Tavily / Brave）。
- **沙箱化 L3–L4 Agent 引擎与工程级安全**
  - 绑定本地目录（`⌘O`）展开右侧统一停靠栏（`文件 | 产物 | 变更` + 一键撤销）、并行只读代码检索（`glob_files` / `search_workspace`）、最多 8 步自主工具循环（含 `RepeatCallGuard`、`ask_user`、Diff 预览与三档权限策略）、macOS **Seatbelt (`sandbox-exec`)** 工作区写入沙箱、逐级符号链接与敏感路径隔离（`.env` / `.ssh` / 凭证）以及云端出站密钥自动脱敏。
  - 统一可折叠思考与工具执行时间线、零正则 `ranlexer` AST Markdown/公式/Diff 渲染、双模型并排 **`/compare` 竞技场**、离线 **`/voice` 语音听写**、**定时任务**、跨会话 **长期记忆**、`⌘K` 命令与模糊搜索面板，以及完整中英双语界面。

## 常用快捷键（macOS）

| 快捷键 | 功能 |
| --- | --- |
| `⌘K` | 打开命令与全文搜索面板 |
| `⌘N` | 新建对话 |
| `⌘O` | 绑定本地工作区目录 |
| `⌘\` | 展开 / 收起侧边栏 |
| `⌘M` | 打开模型管理 |
| `⌘,` | 打开全窗口偏好设置（设置内 `⌘F` 全局搜索） |
| `⌘T` | 切换深度思考 |
| `⌘⇧W` | 切换实时联网搜索 |
| `⌘⇧K` | 全局悬浮快捷提问 |
| `Esc` | 关闭浮层 / 停止生成 |

## 开发与运行

需安装 [NSH CLI](https://nsh.dev/docs/installation)（`brew install longbridge/tap/nsh`）与 `llama.cpp`（`brew install llama.cpp`）：

```bash
bun install
bun scripts/verify-quality.ts
nsh check
nsh test
nsh run
```

## 五端适配与打包分发

基于 [Longbridge NSH](https://github.com/longbridge/nsh) 一套代码原生编译 5 端：

| 平台 | 原生渲染后端 | 推理引擎 / 远程桥接 | 打包命令 |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | **完全自包含**（内置 `llama-server` + Metal/Accelerate/CPU 动态库） | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | 自动打入 `llama-server.exe` 与运行库 DLL（`Stoa-windows-x64.zip`） | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | 自动打入 `llama-server` 与 `libllama`/`libggml` `.so`（`Stoa-linux-x64.tar.gz`） | `bash scripts/package.sh linux` |
| **Android** | Native Android Views | 移动端伴侣 + 远程桌面（局域网 / 5G 中继）+ 云端 API | `nsh package --target android` |
| **iOS** | UIKit / CoreText | 移动端伴侣 + 远程桌面（局域网 / 5G 中继）+ 云端 API | `nsh run --target ios` |

## 文档与变更日志

- 自托管 5G WebSocket Hibernation 中继部署指南：[`relay/README.md`](relay/README.md)
- 仓库工程规范与安全不变量：[`AGENTS.md`](AGENTS.md)
- 完整架构演进与验证记录：[`changelogs/README.md`](changelogs/README.md)

## 开源协议

[MIT](LICENSE) © 2026 chaxus
