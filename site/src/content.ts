import sitePackage from "../package.json";
export type Lang = "zh" | "en";
export type PlatformId = "macos" | "windows" | "linux" | "android" | "ios";

export interface PlatformSpec {
  id: PlatformId;
  name: string;
  arch: string;
  format: string;
  asset: string;
  /** Whether the latest release has this file. */
  released: boolean;
  category: "desktop" | "mobile";
  descKey: keyof Dict;
  btnKey: keyof Dict;
}

export interface SpecRow {
  labelKey: keyof Dict;
  valueKey: keyof Dict;
}

export interface FaqItem {
  qKey: keyof Dict;
  aKey: keyof Dict;
}

export interface Dict {
  navReleases: string;
  navDocs: string;
  eyebrow: string;
  heroTitlePre: string;
  heroTitleItalic: string;
  heroSub: string;
  allPlatforms: string;
  slimNote: string;
  buildFromSource: string;
  stageCaption: string;
  dlIndex: string;
  dlTitle: string;
  dlDesc: string;
  groupDesktop: string;
  groupMobile: string;
  recommended: string;
  descMac: string;
  descWin: string;
  descLinux: string;
  descAndroid: string;
  descIos: string;
  btnMac: string;
  btnWin: string;
  btnLinux: string;
  btnAndroid: string;
  btnIos: string;
  ctaFor: string;
  latestRelease: string;
  viewRelease: string;
  specIndex: string;
  specTitle: string;
  specEngineLabel: string;
  specEngineVal: string;
  specCloudLabel: string;
  specCloudVal: string;
  specSecLabel: string;
  specSecVal: string;
  specRemoteLabel: string;
  specRemoteVal: string;
  specStackLabel: string;
  specStackVal: string;
  specLicenseLabel: string;
  specLicenseVal: string;
  faqQ1: string;
  faqA1: string;
  faqQ2: string;
  faqA2: string;
  faqQ3: string;
  faqA3: string;
  faqQ4: string;
  faqA4: string;
  agentBarLabel: string;
}

export const SITE_ORIGIN = "https://stoa.chaxus.com";
export const REPO_URL = "https://github.com/chaxus/stoa";
export const RELEASES_BASE = `${REPO_URL}/releases`;
/** How to build the desktop app on a system that has no package yet. */
export const BUILD_GUIDE_URL = `${REPO_URL}#windows--linux-x64`;
export const DEFAULT_VERSION: string = sitePackage.version;
export const DEFAULT_TAG = `v${DEFAULT_VERSION}`;

export const I18N: Record<Lang, Dict> = {
  zh: {
    navReleases: "发布记录",
    navDocs: "文档",
    eyebrow: "LOCAL-FIRST NATIVE AI WORKBENCH",
    heroTitlePre: "本地原生，",
    heroTitleItalic: "静谧而强大的 AI 工作台。",
    heroSub:
      "一套原生代码覆盖 macOS、Windows、Linux、Android 与 iOS。融合本地 GGUF / MLX 引擎、云端多模型容灾、官方 CLI 子进程与 5G 手机远程控制。",
    allPlatforms: "全部 5 个平台",
    slimNote: "轻量安装包（~14 MB）· 首次使用时按需自动安装 llama-server 与语音组件 · MIT 开源",
    buildFromSource: "从源码构建",
    stageCaption: "Stoa — Local Workbench · 原生 AppKit / Metal GPU",
    dlIndex: "01 / DOWNLOADS",
    dlTitle: "选择你的平台",
    dlDesc: "全部安装包托管于 GitHub Releases，桌面端支持独立本地运行，移动端支持 5G 与局域网扫码配对。",
    groupDesktop: "桌面端 · Desktop",
    groupMobile: "移动端伴侣 · Mobile Companion",
    recommended: "当前系统",
    descMac: "Apple Silicon 原生 AppKit 客户端，支持 Metal GPU 加速、Apple MLX 与 Seatbelt 写隔离沙箱。",
    descWin: "Windows 10/11 原生客户端，支持 NVIDIA CUDA / Vulkan 本地推理与云端容灾路由。",
    descLinux: "Linux x64 原生 GTK 桌面端，支持 llama.cpp GPU 加速、MCP 工具链与本地 AI 网关。",
    descAndroid: "arm64-v8a 轻量 APK，扫码配对桌面端，支持 5G 远程对话、高危工具审批与远程控屏。",
    descIos: "iPhone / iPad 原生应用归档（未签名 .app），支持 Xcode、AltStore 或 SideStore 安装。",
    btnMac: "下载 .dmg",
    btnWin: "下载 .zip",
    btnLinux: "下载 .tar.gz",
    btnAndroid: "下载 .apk",
    btnIos: "下载 .zip",
    ctaFor: "下载 {os} 版",
    latestRelease: "Latest",
    viewRelease: "查看 Releases",
    specIndex: "02 / ARCHITECTURE & FAQ",
    specTitle: "规格与常见问题",
    specEngineLabel: "本地推理引擎",
    specEngineVal: "llama.cpp (Metal / CUDA / Vulkan) · Apple MLX · SSD KV Cache 持久化",
    specCloudLabel: "云端与 CLI 路由",
    specCloudVal: "OpenAI / Anthropic / OpenRouter OAuth · Claude / Codex / Gemini 官方 CLI",
    specSecLabel: "安全与隐私边界",
    specSecVal: "macOS Seatbelt 沙箱 · HITL 高危审批 · 出站密钥自动脱敏 · 系统钥匙串",
    specRemoteLabel: "移动端远程联动",
    specRemoteVal: "局域网直连网关 (:11435) · 自建 Cloudflare DO 5G WebSocket 休眠中继",
    specStackLabel: "技术架构",
    specStackVal: "Longbridge NSH 原生宿主 · 100% Bun + TypeScript · 零 Electron 内存开销",
    specLicenseLabel: "开源协议",
    specLicenseVal: "MIT License · 源码完全公开",
    faqQ1: "Stoa 是什么？和普通 Electron AI 客户端有什么区别？",
    faqA1:
      "Stoa 是基于 Longbridge NSH 构建的本地优先原生 AI 工作台（非 Electron），体积约 14 MB，启动快、内存占用低，同时统一管理本地 GGUF/MLX 模型、云端 API 与官方 CLI 子进程。",
    faqQ2: "为什么安装包只有 ~14 MB？本地推理引擎怎么装？",
    faqA2:
      "Stoa 采用轻量壳 + 按需安装策略：如果你已安装 llama-server 或 Ollama/LM Studio 模型，Stoa 会自动复用；未安装时可在「设置 → 引擎与存储」一键下载对应平台的 llama-server 与 Whisper 语音组件。",
    faqQ3: "Android 和 iOS 移动端如何与桌面端联动？",
    faqA3:
      "在桌面端开启 Local AI Gateway 后点击扫码配对，移动端即可通过同一局域网直连（零云端流量）或你自建的免费 Cloudflare Workers 5G 中继远程发任务、审批高危命令和查看桌面屏幕。",
    faqQ4: "AI Agent 或脚本如何自动获取最新版本和下载链接？",
    faqA4:
      "本站点原生提供 /llms.txt（Markdown 摘要）与 /releases.json（结构化 JSON 清单），所有平台直链与版本信息均可零 JS 直接抓取。",
    agentBarLabel: "面向 AI Agent 与自动化：",
  },
  en: {
    navReleases: "Releases",
    navDocs: "Docs",
    eyebrow: "LOCAL-FIRST NATIVE AI WORKBENCH",
    heroTitlePre: "Local AI, ",
    heroTitleItalic: "quietly native.",
    heroSub:
      "One native codebase across macOS, Windows, Linux, Android, and iOS. Uniting local GGUF / MLX inference, multi-provider cloud failover, official CLIs, and 5G mobile remote control.",
    allPlatforms: "All 5 Platforms",
    slimNote: "Slim installer (~14 MB) · downloads llama-server & voice runtimes on demand · MIT Open Source",
    buildFromSource: "Build from source",
    stageCaption: "Stoa — Local Workbench · Native AppKit / Metal GPU",
    dlIndex: "01 / DOWNLOADS",
    dlTitle: "Choose your platform",
    dlDesc: "All binaries are hosted on GitHub Releases. Desktop runs locally and standalone; Mobile pairs over LAN or 5G.",
    groupDesktop: "Desktop",
    groupMobile: "Mobile Companion",
    recommended: "Recommended",
    descMac: "Native Apple Silicon AppKit app with Metal GPU acceleration, Apple MLX, and Seatbelt write sandbox.",
    descWin: "Native Windows 10/11 x64 client with NVIDIA CUDA / Vulkan local inference and cloud failover.",
    descLinux: "Native Linux x64 GTK desktop app with llama.cpp GPU acceleration, MCP tools, and local AI gateway.",
    descAndroid: "Slim arm64-v8a APK. Scan QR to pair with Desktop for 5G chat, HITL approvals, and remote screen.",
    descIos: "Native iPhone / iPad app archive (unsigned .app) ready for Xcode, AltStore, or SideStore signing.",
    btnMac: "Download .dmg",
    btnWin: "Download .zip",
    btnLinux: "Download .tar.gz",
    btnAndroid: "Download .apk",
    btnIos: "Download .zip",
    ctaFor: "Download for {os}",
    latestRelease: "Latest",
    viewRelease: "View Releases",
    specIndex: "02 / ARCHITECTURE & FAQ",
    specTitle: "Specifications & FAQ",
    specEngineLabel: "Local Inference",
    specEngineVal: "llama.cpp (Metal / CUDA / Vulkan) · Apple MLX · SSD KV Cache persistence",
    specCloudLabel: "Cloud & CLI Routing",
    specCloudVal: "OpenAI / Anthropic / OpenRouter OAuth · Claude / Codex / Gemini official CLIs",
    specSecLabel: "Security Boundaries",
    specSecVal: "macOS Seatbelt sandbox · HITL approvals · Outbound secret masking · OS Keychain",
    specRemoteLabel: "Mobile Companion",
    specRemoteVal: "Direct LAN Gateway (:11435) · Self-hosted Cloudflare DO 5G WebSocket relay",
    specStackLabel: "Native Stack",
    specStackVal: "Longbridge NSH native host · 100% Bun + TypeScript · Zero Electron overhead",
    specLicenseLabel: "License",
    specLicenseVal: "MIT License · Fully Open Source",
    faqQ1: "What is Stoa and how is it different from Electron AI apps?",
    faqA1:
      "Stoa is a local-first native AI workbench built on Longbridge NSH (not Electron). It ships as a ~14 MB slim binary with instant startup and low memory footprint, unifying local GGUF/MLX models, cloud APIs, and official CLI agents.",
    faqQ2: "Why is the installer only ~14 MB? Where is the local LLM engine?",
    faqA2:
      "Stoa uses an on-demand runtime architecture. It automatically reuses any existing llama-server or Ollama/LM Studio GGUF weights on your machine, or installs llama-server and Whisper voice assets in one click inside Settings → Engine & Storage.",
    faqQ3: "How do Android and iOS connect to Stoa Desktop?",
    faqA3:
      "Start the Local AI Gateway on Desktop and scan the QR code from Stoa Mobile. On the same Wi-Fi it connects directly over LAN with zero cloud traffic; over 5G it bridges through your own free-tier Cloudflare Workers Durable Objects relay.",
    faqQ4: "How can AI agents or automation scripts discover the latest binaries?",
    faqA4:
      "This site serves /llms.txt (LLM-friendly Markdown summary) and /releases.json (structured JSON release manifest), and pre-renders all download URLs directly in static HTML for zero-JS crawlers.",
    agentBarLabel: "For AI Agents & Automation:",
  },
};

export const DESKTOP_PLATFORMS: readonly PlatformSpec[] = [
  { id: "macos", name: "macOS", arch: "Apple Silicon", format: "DMG", asset: "Stoa-macos.dmg", released: true, category: "desktop", descKey: "descMac", btnKey: "btnMac" },
  { id: "windows", name: "Windows", arch: "x64", format: "ZIP", asset: "Stoa-windows-x64.zip", released: false, category: "desktop", descKey: "descWin", btnKey: "btnWin" },
  { id: "linux", name: "Linux", arch: "x64 · GTK", format: "TAR.GZ", asset: "Stoa-linux-x64.tar.gz", released: false, category: "desktop", descKey: "descLinux", btnKey: "btnLinux" },
];

export const MOBILE_PLATFORMS: readonly PlatformSpec[] = [
  { id: "android", name: "Android", arch: "arm64-v8a", format: "APK", asset: "Stoa-android.apk", released: true, category: "mobile", descKey: "descAndroid", btnKey: "btnAndroid" },
  { id: "ios", name: "iOS", arch: "iPhone · iPad", format: "ZIP (.app)", asset: "Stoa-ios.zip", released: true, category: "mobile", descKey: "descIos", btnKey: "btnIos" },
];

export const ALL_PLATFORMS: readonly PlatformSpec[] = [...DESKTOP_PLATFORMS, ...MOBILE_PLATFORMS];
export const RELEASED_PLATFORMS: readonly PlatformSpec[] = ALL_PLATFORMS.filter((p) => p.released);

export const SPEC_ROWS: readonly SpecRow[] = [
  { labelKey: "specEngineLabel", valueKey: "specEngineVal" },
  { labelKey: "specCloudLabel", valueKey: "specCloudVal" },
  { labelKey: "specSecLabel", valueKey: "specSecVal" },
  { labelKey: "specRemoteLabel", valueKey: "specRemoteVal" },
  { labelKey: "specStackLabel", valueKey: "specStackVal" },
  { labelKey: "specLicenseLabel", valueKey: "specLicenseVal" },
];

export const FAQ_ITEMS: readonly FaqItem[] = [
  { qKey: "faqQ1", aKey: "faqA1" },
  { qKey: "faqQ2", aKey: "faqA2" },
  { qKey: "faqQ3", aKey: "faqA3" },
  { qKey: "faqQ4", aKey: "faqA4" },
];
