<p align="center">
  <img src="assets/icon.png" width="84" height="84" alt="Stoa App Icon" />
</p>

<h1 align="center">Stoa</h1>

<p align="center"><a href="README.md">English</a> | 简体中文</p>

基于 [Longbridge NSH (Native Shell)](https://github.com/longbridge/nsh) 与 [`llama.cpp`](https://github.com/ggml-org/llama.cpp) 构建的原生跨平台本地大模型工作台。

Stoa 围绕两个核心原则设计：**极致轻量的原生壳**（AppKit / Win32 / GTK4 / UIKit / Android + Rust 运行时，零 Electron 内存税，把宝贵的统一内存全部留给权重与 KV Cache），以及**开箱即用的本地极限性能调优**（零显存 N-gram / Draft / 原生 MTP 投机解码、`cache_prompt` 与 SSD KV Slot 持久化、非对称 KV 量化、动态 Thinking 预算与一键模型切换）。

## 已实现核心能力

- **零 Electron 原生界面与极简主栏**
  - 亚秒级启动，无 WebView 内存开销；主顶栏仅保留高频控制项（侧边栏、当前会话/模型状态、`Thinking`、`Engine` 抽屉、`Export MD`、`Quick Ask ⌘⇧K`），全部底层调优参数收敛于可折叠的 **Engine & Tuning 抽屉**。
- **内置 `llama-server` / Apple MLX 双引擎生命周期管理**
  - **外部 GGUF 自动扫描与断点续传**：自动扫描 Stoa、LM Studio、Ollama、HuggingFace 与 `llama.cpp` 本地缓存目录，已有权重直接复用不重复下载；未缓存模型支持 `curl -C -` HTTP Range 断点续传。
  - **一键启动与极限参数**：内置 `Qwen3.5-9B (Q6_K)`、`Gemma4-12B-QAT (Q4_K_M)`、`Gemma4-E4B (Q6_K)` 及进阶模型（`Ministral-3-14B`、`Devstral-24B`、`Gemma4-26B-A4B`、`Qwen3.5-35B-A3B` 自动 `--cpu-moe`）；自动启用 `--jinja`、Flash Attention (`-fa on`)、GPU 全卸载 (`-ngl 99`)、`16K / 32K Q8 / 32K Q8/Q4 / 64K Q4` 四档 KV Cache、`N-gram / Draft / MTP` 三档投机解码，以及 SSD KV Slot 持久化（`--slot-save-path`）。
  - **Apple Silicon 进阶支持**：macOS 端支持切换 `Apple MLX`（`mlx_lm.server`），并提供一键复制安全计算的 `sudo sysctl iogpu.wired_limit_mb=...` 显存上限解锁命令。
- **文件挂载式本地 RAG、Auto-Router 与轻量 Harness**
  - **文件挂载式本地 RAG**：通过原生文件选择器（`+ Doc`）挂载 `.md / .txt / 代码文件`，零额外内存开销完成本地 TF-IDF 召回并压缩长对话历史（Rolling Compaction），大幅压低长文冷 Prefill 耗时。
  - **零延迟启发式 Auto-Router**：按输入特征自动匹配 Thinking 预算与路由建议（含图 -> 4B 视觉、并发/数学排错 -> Thinking ON、超长文本 -> Cloud）。
  - **轻量 Harness + Streamable HTTP MCP Host**：一键开启 GBNF 强约束 `JSON` 输出，内置 4 个安全工具 + 标准 Streamable HTTP MCP Host（总工具数严格控制在 `<= 8` 且输出自动裁剪至 `<= 2,400` 字符，防止本地小模型工具调用失稳）。
- **本地 OpenAI 兼容 AI 网关（`:11435`）**
  - 内置零依赖本地网关（`scripts/stoa-gateway.mjs`），暴露 `http://127.0.0.1:11435/v1`，让 Cursor、VS Code、Zed、Claude Code 等外部工具直接复用 Stoa 的本地与云端混合路由。
- **日常体验、语音闭环与系统级安全**
  - **多模态与快捷入口**：支持选图 / 剪贴板粘贴截图离线 OCR、菜单栏 `Tray` 与全局 `⌘⇧K`（Windows/Linux 为 `Ctrl+⇧K`）悬浮 `Quick Ask` 窗口。
  - **会话管理**：侧边栏实时搜索、单条消息 `Edit & Branch` 分叉重发、`Regenerate`、一键导出 Markdown（含折叠 Thinking）。
  - **离线语音闭环**：跨平台离线朗读 TTS（macOS `/usr/bin/say`、Windows `System.Speech`、Linux `espeak-ng`）+ 离线语音输入 STT（本地 `whisper-cli`）。
  - **功耗与隐私安全**：`Idle Auto-Unload`（默认空闲 `10m` 自动将 KV 保存到 SSD 并停服释放内存）、`Eco` 静音模式（`-b 512 -ub 256`），以及跨平台系统密钥库（macOS Keychain / Windows DPAPI / Linux `secret-tool`）隔离 Cloud API Key，绝不明文落盘。

## 开发与运行

需安装 [NSH CLI](https://nsh.dev/docs/installation)（`brew install longbridge/tap/nsh`）与 `llama.cpp`（`brew install llama.cpp`）：

```bash
nsh check
nsh test
nsh run
```

## 五端适配与打包分发

基于 Longbridge NSH 一套代码原生适配 5 个平台：

| 平台 | 原生渲染后端 | 推理模式 | 打包命令 |
| --- | --- | --- | --- |
| **macOS** | AppKit / CoreText | 内置 `llama-server` (Metal) / MLX + Tray + `⌘⇧K` + Cloud | `bash scripts/package.sh macos` / `bash scripts/package-dmg.sh` |
| **Windows** | Win32 / DirectWrite | 内置 `llama-server.exe` (CUDA/Vulkan/CPU) + Tray + `Ctrl+⇧K` + Cloud | `pwsh scripts/package-windows.ps1` |
| **Linux** | GTK 4 / Pango | 内置 `llama-server` + `/proc/meminfo` Fit Guard + `Ctrl+⇧K` + Cloud | `bash scripts/package.sh linux` |
| **iOS** | UIKit / CoreText | 响应式抽屉 + 局域网 `llama-server` + Cloud | `bash scripts/package.sh ios` |
| **Android** | Native Android Views | 响应式抽屉 + 局域网 `llama-server` + Cloud | `bash scripts/package.sh android` |

GitHub Actions（`.github/workflows/build-all.yml`）已配置自动执行 `nsh check`、`nsh test`、`nsh build` 及 macOS / Linux / Windows 跨平台打包。

## 变更日志

详见 [`changelogs/README.md`](changelogs/README.md)，按时间顺序记录每次架构决策、取舍与验证结果。

## 开源协议

[MIT](LICENSE) © 2026 chaxus
