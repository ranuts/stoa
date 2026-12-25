<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center"><a href="README.md">English</a> | 简体中文</p>

基于 [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) 与 [`llama.cpp`](https://github.com/ggml-org/llama.cpp) 构建的原生跨平台本地大模型工作台。

Stoa 围绕两个核心原则设计：**极致轻量的原生自包含壳**（AppKit / Win32 / GTK4 / UIKit / Android + Rust 运行时，约 27 MB 自包含 macOS 安装包，已内置 `llama-server` 与 Metal GPU 引擎，免装 Homebrew 与 `llama.cpp`、零 Electron 内存税），以及**开箱拉满的本地极限性能**（默认 `32K Q8` KV 量化、零显存 `N-gram` 投机解码、`cache_prompt` + SSD KV 持久化、无感自动启停与完整的本地 Agent 工作台）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/screenshot-light.png" />
    <img src="assets/screenshot-light.png" alt="Stoa 原生本地大模型工作台" width="880" />
  </picture>
</p>

## 快速开始（一键安装与使用）

### macOS（Apple Silicon）— 开箱零依赖

> **`Stoa.app` 已内置完整推理引擎**（`llama-server` + Metal GPU / Accelerate / Apple Silicon CPU 全部动态库），**无需安装 Homebrew，也无需单独安装 `llama.cpp`**。首次打开只需下载一次 GGUF 模型权重（或自动复用本机已有的 Ollama / LM Studio / HuggingFace 缓存）。

**方式一：终端一行命令一键安装（推荐）**

```bash
curl -fsSL https://raw.githubusercontent.com/chaxus/stoa/main/scripts/install.sh | bash
```

自动下载最新 `Stoa-macos.dmg`（若尚未发布 Release 则自动通过 Homebrew 本地构建）、安装到 `/Applications/Stoa.app`、解除免签名隔离标记并直接启动。

**方式二：直接下载 DMG 安装包**

1. 前往 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-macos.dmg`**；
2. 双击挂载并将 **`Stoa.app`** 拖入 **`Applications（应用程序）`**；
3. 由于采用开源免签名分发，首次打开若系统提示“已损坏”或“无法验证开发者”，在终端执行一次即可正常打开：
   ```bash
   xattr -cr /Applications/Stoa.app
   ```

**方式三：Homebrew Cask 安装**

```bash
brew install --cask --no-quarantine https://raw.githubusercontent.com/chaxus/stoa/main/packaging/homebrew/stoa.rb
```

### Windows（x64）— 解压即用

1. 前往 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-windows-x64.zip`**（已内置 `llama-server.exe` 与运行库 DLL，无需单独装 `llama.cpp`）。
2. 解压后双击运行 **`Stoa.exe`** 即可。

### Linux（x64）— 解压即用

1. 前往 [GitHub Releases](https://github.com/chaxus/stoa/releases/latest) 下载 **`Stoa-linux-x64.tar.gz`**（已内置 `llama-server` 与 `libllama`/`libggml` 动态库）。
2. 解压并启动：
   ```bash
   tar -xzf Stoa-linux-x64.tar.gz -C stoa && ./stoa/Stoa
   ```

### iOS / Android（移动端伴侣模式）

受移动系统沙盒限制，移动端无法直接拉起桌面级 `llama-server` 二进制；可通过 `bash scripts/package.sh ios|android` 编译安装到手机，并在桌面端「设置 → 连接与扩展」开启 **Local AI Gateway (`:11435`)** 局域网共享电脑本地模型，或直连云端 API。

### 首次启动（30 秒开聊）

1. **打开 Stoa**：自动检测本机统一内存并推荐最合适的本地模型（16 GB 推荐 `Qwen3.5-9B`，32 GB+ 推荐 `Qwen3.5-35B-A3B`）。
2. **加载模型（`⌘M`）**：点击任意模型的 **下载并启动**，或直接把本地已有 `.gguf` 文件拖进窗口；Stoa 也会自动扫描复用本机 **Ollama / LM Studio / HuggingFace** 缓存中的模型，无需重复下载。
3. **开始对话**：直接提问即可；按 `⌘O` 绑定本地代码/文档目录即可分析项目文件，打开 **设置（`⌘,`）→ 模型 → 云端服务商** 可按需接入 DeepSeek / ChatGPT / Claude / Grok 或自定义 OpenAI 兼容网关，打开 **连接与扩展** 可一键连接本地 Chrome 实时搜索或 Context7 官方文档 MCP。

## 核心能力

- **统一「思考与执行过程」链 & 无边框推理体验**：流式思考实时展示单行段落摘要与秒表计时，完成后自动收敛为回答上方的极简细线顶栏（如 `已思考 4.2s · 1 次检索 ›`），搭配确定性 `ranlexer` AST Markdown/公式渲染与原生 `<Link>` 悬停交互。
- **双通道实时联网搜索 & 工作区安全沙箱**：支持直连本地 Chrome（`chrome-devtools-mcp`）或可选系统钥匙串加密的云端搜索 API（Tavily / Brave Search，免 macOS 磁盘权限）；内置工作区只读沙箱与敏感路径（`.env` / `.ssh` / 凭证）防提示词注入拦截，并在设置中提供 macOS 系统权限一键自检。
- **无感自动启停 + 后台菜单栏常驻**
  - 启动自动预热上次使用的本地模型并恢复 SSD KV Cache，无需手动启停；
  - 关闭主窗口退居 macOS 顶部菜单栏（`⌘⇧K` 快捷提问与 `:11435` 网关保持待命），空闲/后台自动存 KV 释放 6–9 GB 内存，下次发消息自动秒级拉起。
- **开箱拉满的本地推理性能（`llama.cpp` + Apple MLX）**
  - 默认启用 `32K Q8` KV 量化、Flash Attention、GPU 全卸载、`N-gram` 投机解码（可选 `Draft` / 原生 `MTP`）与稀疏 MoE `--cpu-moe` 分流；
  - 自动扫描 Stoa / LM Studio / Ollama / HuggingFace / `llama.cpp` 本地缓存，支持手动导入任意 `.gguf`、断点续传进度条与取消、实时进程 RSS 显存监控及硬件适配守卫。
- **主动联网增强 + 可搜索 Connectors / MCP 目录**
  - 内置可搜索连接器目录：一键直连 **本地 Google Chrome (`chrome-devtools-mcp --autoConnect`)**、**Context7 实时官方文档 MCP**、自定义 Streamable HTTP MCP 与 **本地 OpenAI 网关 (`:11435`)**；
  - 仅通过官方 **本地 Chrome (`chrome-devtools-mcp`)** 与你配置的 MCP 进行联网检索，内置相关性门控与 Human-in-the-Loop 配置引导（未配置可一键连接或切换纯本地离线模式），回答顶部展示可点击来源卡片。
- **云端服务商独立管理（可选本地 + 云端混合）**
  - 「设置 → 模型 → 云端服务商」提供折叠式列表管理 **DeepSeek / ChatGPT / Claude / Grok** 及 **自定义 OpenAI 兼容服务商**（OpenRouter / 硅基流动 / One-API / vLLM），各服务商独立系统 Keychain 加密密钥、可自定义 Base URL、支持 `GET /v1/models` 一键拉取与手动添加模型 ID，原生兼容 Anthropic Messages API。
- **本地工作区、右侧 Artifacts 视窗与 L3–L4 人机协同 Agent**
  - 一键绑定本地目录（`⌘O`），展开右侧统一停靠栏（`文件 | 产物` 双标签、Maple Mono 实时代码预览、一键 `@` 挂载 RAG、`Finder / Term / Code` 快速打开、原生 `另存…` 导出产物）；
  - 最多 8 步自主工具调用循环（含重复调用守卫、超大输出落盘、按行切片读文件、`read_chrome_tab`、`ask_user` 任务中途反问、Shell / AppleScript / 打开应用），支持细粒度命令/目录审批作用域、拒绝附带纠偏指令、文件写入 Diff 预览 + 一键撤销，以及三档权限选择弹窗（`询问审批 / 仅只读 / 自动执行`）。
- **原生桌面交互与个性化**
  - 极简输入框（`+` 浮层菜单、原地本地/云端模型切换与精准下载状态标签、三档权限弹窗、生成中排队/立即打断策略、拖入 GGUF/文档/图片直接识图）、全局 `⌘K` 命令与全文搜索面板、侧栏时间分组与两步防误删保护、自定义 `/` 技能模板；
  - 全画布 **定时任务** 自动化工作区（内置一键模板）、设置内 **长期记忆** 管理、跨段落鼠标划词复制、可点击外部超链接、代码语法高亮，以及 EMA 缓冲 + 块缓存的丝滑流式渲染；
  - `index.json` + `threads/<id>.jsonl` 分文件持久化、云端密钥自动脱敏、全量中英双语界面与性能指标、`ranui` 浅色/深色/自动主题。

## 常用快捷键（macOS）

| 快捷键 | 功能 |
| --- | --- |
| `⌘K` | 打开命令与全文搜索面板 |
| `⌘N` | 新建对话 |
| `⌘O` | 绑定本地工作区目录 |
| `⌘\` | 展开 / 收起侧边栏 |
| `⌘M` | 打开模型管理 |
| `⌘,` | 打开偏好设置 |
| `⌘T` | 切换深度思考 |
| `⌘⇧W` | 切换实时联网搜索 |
| `⌘⇧K` | 全局悬浮快捷提问 |
| `Esc` | 关闭浮层 / 停止生成 |

## 开发与运行

需安装 [NSH CLI](https://nsh.dev/docs/installation)（`brew install longbridge/tap/nsh`）与 `llama.cpp`（`brew install llama.cpp`）：

```bash
nsh check
nsh test
nsh run
```

## 五端适配与打包分发

基于 [Longbridge NSH](https://github.com/longbridge/nsh) 一套代码原生编译 5 端：

| 平台 | 原生渲染后端 | 推理引擎打包方式 | 打包命令 |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | **完全自包含**（内置 `llama-server` + Metal/Accelerate/CPU 动态库，约 27 MB DMG，免装 Homebrew/`llama.cpp`） | `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | 若 `PATH` 存在 `llama-server.exe` 则自动打入 `bin/` 与 DLL（产出 `Stoa-windows-x64.zip`）；否则可自行安装 `llama.cpp` 或连云端 API | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | 若 `PATH` 存在 `llama-server` 则自动打入 `bin/` 与 `.so`（产出 `Stoa-linux-x64.tar.gz`）；否则可自行安装 `llama.cpp` | `bash scripts/package.sh linux` |
| **iOS** | UIKit / CoreText | 连接局域网桌面端 Stoa（`:11435` 本地网关 / `llama-server`）或云端 API | `bash scripts/package.sh ios` |
| **Android** | Native Android Views | 连接局域网桌面端 Stoa（`:11435` 本地网关 / `llama-server`）或云端 API | `bash scripts/package.sh android` |

> **Windows / Linux 自包含打包提示**：打包前先从 [`llama.cpp` Releases](https://github.com/ggml-org/llama.cpp/releases) 下载对应平台二进制并加入 `PATH`，打包脚本就会自动将其连同动态库一起打入成品包。**iOS / Android 移动端**可在桌面端「设置 → 连接与扩展」开启 **Local AI Gateway (`:11435`)**，局域网共享电脑本地模型。

## 变更日志

详见 [`changelogs/README.md`](changelogs/README.md)。

## 开源协议

[MIT](LICENSE) © 2026 chaxus
