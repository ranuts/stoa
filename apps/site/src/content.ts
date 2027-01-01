import { version } from "../../stoa/nsh.json";

export type Lang = "zh" | "en";
export type PlatformId = "macos" | "windows" | "linux" | "android" | "ios";

export interface PlatformSpec {
  id: PlatformId;
  name: string;
  arch: string;
  format: string;
  /** File name in a release; empty when the app is only built from source. */
  asset: string;
  /** Whether the latest release has this file. */
  released: boolean;
  category: "desktop" | "mobile";
  descKey: keyof Dict;
}

export interface SpecRow {
  kickerKey: keyof Dict;
  labelKey: keyof Dict;
  valueKey: keyof Dict;
}

export interface FaqItem {
  qKey: keyof Dict;
  aKey: keyof Dict;
}

export interface Dict {
  navDownloads: string;
  navReleases: string;
  eyebrow: string;
  heroTitlePre: string;
  heroTitleItalic: string;
  heroSub: string;
  slimNote: string;
  buildFromSource: string;
  stageCaption: string;
  previewDark: string;
  previewLight: string;
  dlIndex: string;
  dlTitle: string;
  dlDesc: string;
  dlNotPublic: string;
  notPublicShort: string;
  groupDesktop: string;
  groupMobile: string;
  currentDevice: string;
  copyCmd: string;
  copiedCmd: string;
  installHint: string;
  apkQuickCta: string;
  downloadAction: string;
  scanApkTitle: string;
  scanApkSub: string;
  androidFeatures: string;
  shaVerify: string;
  allReleases: string;
  descMac: string;
  descWin: string;
  descLinux: string;
  descAndroid: string;
  descIos: string;
  ctaFor: string;
  viewRelease: string;
  specIndex: string;
  specTitle: string;
  specSub: string;
  specEngineKicker: string;
  specEngineLabel: string;
  specEngineVal: string;
  specCloudKicker: string;
  specCloudLabel: string;
  specCloudVal: string;
  specSecKicker: string;
  specSecLabel: string;
  specSecVal: string;
  specRemoteKicker: string;
  specRemoteLabel: string;
  specRemoteVal: string;
  specStackKicker: string;
  specStackLabel: string;
  specStackVal: string;
  specLicenseKicker: string;
  specLicenseLabel: string;
  specLicenseVal: string;
  faqIndex: string;
  faqTitle: string;
  faqQ1: string;
  faqA1: string;
  faqQ2: string;
  faqA2: string;
  faqQ3: string;
  faqA3: string;
  faqQ4: string;
  faqA4: string;
}

export const SITE_ORIGIN = "https://stoa.chaxus.com";
export const REPO_URL = "https://github.com/ranuts/stoa";
export const RELEASES_BASE = `${REPO_URL}/releases`;
export const INSTALL_CMD = "curl -fsSL https://raw.githubusercontent.com/ranuts/stoa/main/scripts/install.sh | bash";
export const ANDROID_APK_URL = `${RELEASES_BASE}/latest/download/Stoa-android.apk`;
/**
 * Whether everybody can open the repository and its releases.
 */
export const DOWNLOADS_PUBLIC: boolean = true;
/** How to build the app for a system that has no package. */
export const BUILD_GUIDE_URL = `${REPO_URL}#multi-platform-support--packaging`;
export const DEFAULT_VERSION: string = version;
export const DEFAULT_TAG = `v${DEFAULT_VERSION}`;

export const I18N: Record<Lang, Dict> = {
  zh: {
    navDownloads: "全部平台",
    navReleases: "更新日志",
    eyebrow: "原生本地优先 AI 工作台",
    heroTitlePre: "本地原生，",
    heroTitleItalic: "静谧而强大的 AI 工作台",
    heroSub:
      "一套原生客户端覆盖 macOS、Windows、Linux 与 Android。统一调度本地 GGUF / MLX 模型、官方 CLI 与并行 Git 工作副本，并配对手机随时远程接管。",
    slimNote: "轻量原生包 · 按需安装本地推理与语音引擎 · MIT 开源协议",
    buildFromSource: "从源码构建",
    stageCaption: "Stoa Workbench · 原生宿主渲染",
    previewDark: "深色",
    previewLight: "浅色",
    dlIndex: "01 / DOWNLOADS",
    dlTitle: "全平台原生安装包",
    dlDesc: "桌面端开箱独立运行，Android 伴侣扫码即可直装并与电脑局域网或 5G 端到端加密配对。",
    dlNotPublic: "安装包暂未公开，目前可以先使用网页版。下面是 Stoa 支持的平台。",
    notPublicShort: "暂未公开",
    groupDesktop: "桌面端 · DESKTOP",
    groupMobile: "移动端伴侣 · MOBILE COMPANION",
    currentDevice: "当前设备",
    copyCmd: "复制命令",
    copiedCmd: "已复制 ✓",
    installHint: "macOS 终端一键安装（自动校验 SHA-256）",
    apkQuickCta: "Android APK",
    downloadAction: "下载 {fmt}",
    scanApkTitle: "手机扫码直装 APK",
    scanApkSub: "直链最新 GitHub Release · arm64-v8a",
    androidFeatures: "原生流式语音 · 相机拍照 · 审阅 Diff · 锁屏远程桌面",
    shaVerify: "SHA-256 校验和",
    allReleases: "历史版本与更新日志",
    descMac: "Apple Silicon 原生 AppKit 客户端，支持 Metal / MLX、Git 并行独立副本与 Seatbelt 沙箱。",
    descWin: "Windows 10/11 原生客户端，支持 NVIDIA CUDA / Vulkan 本地推理、官方 CLI 与云端容灾。",
    descLinux: "Linux x64 原生 GTK4 桌面端，支持 llama.cpp GPU 加速、bubblewrap 沙箱与本地网关。",
    descAndroid: "arm64-v8a 轻量原生 APK，预打包语音转写、拍照与系统分享；支持进程内 OTA 热更新，扫码配对后可审批命令、审阅 Diff 并解锁远控 Mac。",
    descIos: "iPhone / iPad 原生 UIKit 应用，暂未上架 App Store，可通过 Xcode 从源码直接签名运行。",
    ctaFor: "下载 {os} 版",
    viewRelease: "前往 Releases",
    specIndex: "02 / ARCHITECTURE",
    specTitle: "为速度、隐私与掌控感而建",
    specSub: "告别臃肿的 Electron 壳，每一层都围绕本地算力、确定性沙箱与跨端协作打磨。",
    specEngineKicker: "LOCAL RUNTIME",
    specEngineLabel: "本地推理引擎",
    specEngineVal: "llama.cpp (Metal / CUDA / Vulkan) · Apple MLX · SSD KV Cache 持久化",
    specCloudKicker: "UNIFIED ROUTING",
    specCloudLabel: "云端与官方 CLI",
    specCloudVal: "OpenAI / Anthropic / OpenRouter OAuth · Claude / Codex / Antigravity 官方 CLI",
    specSecKicker: "ISOLATION",
    specSecLabel: "安全与隐私边界",
    specSecVal: "macOS Seatbelt / Linux bwrap 沙箱 · HITL 高危审批 · 出站密钥自动脱敏 · 系统钥匙串",
    specRemoteKicker: "COMPANION",
    specRemoteLabel: "移动端远程联动",
    specRemoteVal: "局域网直连网关 (:11435) · 自建 Cloudflare DO 5G 中继 · RFB 3.8 锁屏远程桌面",
    specStackKicker: "FOOTPRINT",
    specStackLabel: "零 Electron 架构",
    specStackVal: "Longbridge NSH 原生宿主 · 100% Bun + TypeScript · ~18 MB 轻量启动与低内存占用",
    specLicenseKicker: "OPEN SOURCE",
    specLicenseLabel: "完全开源与校验",
    specLicenseVal: "MIT License · 公开构建流水线 · 签名 OTA 热更新与 SHA-256 完整性校验",
    faqIndex: "03 / FAQ",
    faqTitle: "常见问题",
    faqQ1: "Stoa 是什么？和普通 Electron AI 客户端有什么区别？",
    faqA1:
      "Stoa 是基于 Longbridge NSH 构建的本地优先原生 AI 工作台（非 Electron），体积轻量、启动迅速、内存占用低，同时统一管理本地 GGUF/MLX 模型、云端 API 与官方 CLI 子进程。",
    faqQ2: "为什么安装包这么小？本地大模型引擎怎么安装？",
    faqA2:
      "Stoa 采用轻量壳 + 按需安装策略：如果你已安装 llama-server 或 Ollama/LM Studio 模型，Stoa 会自动复用；未安装时可在「设置 → 引擎与存储」一键下载对应平台的 llama-server 与 Whisper 语音组件。",
    faqQ3: "Android 和 iOS 移动端如何与桌面端联动？",
    faqA3:
      "在桌面端的「设置 → 手机与接口」打开「允许手机连接这台电脑」，再用手机扫码配对，移动端即可通过同一局域网直连（零云端流量）或你自建的免费 Cloudflare Workers 5G 中继远程发任务、审批高危命令和查看桌面屏幕。",
    faqQ4: "AI Agent 或自动化脚本如何获取最新版本和直链？",
    faqA4:
      "直接读取 /releases.json 即可获得当前版本号与各平台安装包直链，/llms.txt 提供同等内容的 Markdown 摘要。",
  },
  en: {
    navDownloads: "Downloads",
    navReleases: "Changelog",
    eyebrow: "LOCAL-FIRST NATIVE AI WORKBENCH",
    heroTitlePre: "Local AI, ",
    heroTitleItalic: "quietly native.",
    heroSub:
      "One native workbench across macOS, Windows, Linux, and Android. Unify local GGUF / MLX models, official CLIs, parallel Git work-copies, and E2EE mobile control.",
    slimNote: "Slim native binaries · on-demand local inference & voice runtimes · MIT License",
    buildFromSource: "Build from source",
    stageCaption: "Stoa Workbench · Native Host Rendering",
    previewDark: "Dark",
    previewLight: "Light",
    dlIndex: "01 / DOWNLOADS",
    dlTitle: "Native builds for every device",
    dlDesc: "Desktop runs standalone with local GPUs; Android Companion pairs via QR over direct LAN or self-hosted 5G E2EE relay.",
    dlNotPublic: "Downloads are not public yet. The web app works today. These are the platforms Stoa runs on.",
    notPublicShort: "Not public yet",
    groupDesktop: "DESKTOP",
    groupMobile: "MOBILE COMPANION",
    currentDevice: "This device",
    copyCmd: "Copy",
    copiedCmd: "Copied ✓",
    installHint: "macOS one-line install (verifies SHA-256 automatically)",
    apkQuickCta: "Android APK",
    downloadAction: "Download {fmt}",
    scanApkTitle: "Scan to install APK",
    scanApkSub: "Direct GitHub Release · arm64-v8a",
    androidFeatures: "Streaming STT · Camera · Diff Review · Lock-Screen Desktop",
    shaVerify: "SHA-256 Checksums",
    allReleases: "All Releases & Changelogs",
    descMac: "Native Apple Silicon AppKit app with Metal / MLX, parallel Git working copies, and Seatbelt sandbox.",
    descWin: "Native Windows 10/11 x64 client with NVIDIA CUDA / Vulkan local inference, official CLIs, and cloud failover.",
    descLinux: "Native Linux x64 GTK4 desktop app with llama.cpp GPU acceleration, bubblewrap sandbox, and local gateway.",
    descAndroid: "Slim arm64-v8a APK with native voice/camera/share and in-app OTA restarts. Pair by QR to review diffs, approve tools, and view/unlock Mac.",
    descIos: "Native iPhone / iPad UIKit app. No App Store binary yet — build and sign directly from source with Xcode.",
    ctaFor: "Download for {os}",
    viewRelease: "View Releases",
    specIndex: "02 / ARCHITECTURE",
    specTitle: "Engineered for speed, privacy, and control",
    specSub: "No bloated Electron shell — every layer is tuned for local silicon, deterministic sandboxes, and seamless handoff.",
    specEngineKicker: "LOCAL RUNTIME",
    specEngineLabel: "Local Inference",
    specEngineVal: "llama.cpp (Metal / CUDA / Vulkan) · Apple MLX · SSD KV Cache persistence",
    specCloudKicker: "UNIFIED ROUTING",
    specCloudLabel: "Cloud & Official CLIs",
    specCloudVal: "OpenAI / Anthropic / OpenRouter OAuth · Claude / Codex / Antigravity official CLIs",
    specSecKicker: "ISOLATION",
    specSecLabel: "Security Boundaries",
    specSecVal: "macOS Seatbelt / Linux bwrap · HITL approvals · Outbound secret masking · OS Keychain",
    specRemoteKicker: "COMPANION",
    specRemoteLabel: "Mobile Companion",
    specRemoteVal: "Direct LAN Gateway (:11435) · Self-hosted Cloudflare DO 5G relay · RFB 3.8 lock-screen desktop",
    specStackKicker: "FOOTPRINT",
    specStackLabel: "Zero-Electron Stack",
    specStackVal: "Longbridge NSH native host · 100% Bun + TypeScript · ~18 MB slim binary & low memory",
    specLicenseKicker: "OPEN SOURCE",
    specLicenseLabel: "Open & Verifiable",
    specLicenseVal: "MIT License · public release CI · signed OTA updates & SHA-256 verification",
    faqIndex: "03 / FAQ",
    faqTitle: "Frequently asked questions",
    faqQ1: "What is Stoa and how is it different from Electron AI apps?",
    faqA1:
      "Stoa is a local-first native AI workbench built on Longbridge NSH (not Electron). It ships as a slim binary with instant startup and low memory footprint, unifying local GGUF/MLX models, cloud APIs, and official CLI agents.",
    faqQ2: "Why is the installer so small? Where is the local LLM engine?",
    faqA2:
      "Stoa uses an on-demand runtime architecture. It automatically reuses any existing llama-server or Ollama/LM Studio GGUF weights on your machine, or installs llama-server and Whisper voice assets in one click inside Settings → Engine & Storage.",
    faqQ3: "How do Android and iOS connect to Stoa Desktop?",
    faqA3:
      "On Desktop, turn on “Allow phone connection” in Settings → Phone & API, then scan the QR code with Stoa Mobile. On the same Wi-Fi it connects directly over LAN with zero cloud traffic; over 5G it bridges through your own free-tier Cloudflare Workers Durable Objects relay.",
    faqQ4: "How can AI agents or automation scripts discover the latest binaries?",
    faqA4:
      "Read /releases.json for the latest tag and direct per-platform download URLs, or /llms.txt for the same summary in Markdown.",
  },
};

export const DESKTOP_PLATFORMS: readonly PlatformSpec[] = [
  { id: "macos", name: "macOS", arch: "Apple Silicon · AppKit", format: "DMG", asset: "Stoa-macos.dmg", released: true, category: "desktop", descKey: "descMac" },
  { id: "windows", name: "Windows", arch: "Windows 10/11 · x64", format: "ZIP", asset: "Stoa-windows-x64.zip", released: true, category: "desktop", descKey: "descWin" },
  { id: "linux", name: "Linux", arch: "x64 · GTK4", format: "TAR.GZ", asset: "Stoa-linux-x64.tar.gz", released: true, category: "desktop", descKey: "descLinux" },
];

export const MOBILE_PLATFORMS: readonly PlatformSpec[] = [
  { id: "android", name: "Android", arch: "arm64-v8a · Native", format: "APK", asset: "Stoa-android.apk", released: true, category: "mobile", descKey: "descAndroid" },
  { id: "ios", name: "iOS", arch: "iPhone · iPad", format: "Xcode", asset: "", released: false, category: "mobile", descKey: "descIos" },
];

export const ALL_PLATFORMS: readonly PlatformSpec[] = [...DESKTOP_PLATFORMS, ...MOBILE_PLATFORMS];
export const RELEASED_PLATFORMS: readonly PlatformSpec[] = ALL_PLATFORMS.filter((p) => p.released);

export const SPEC_ROWS: readonly SpecRow[] = [
  { kickerKey: "specEngineKicker", labelKey: "specEngineLabel", valueKey: "specEngineVal" },
  { kickerKey: "specCloudKicker", labelKey: "specCloudLabel", valueKey: "specCloudVal" },
  { kickerKey: "specSecKicker", labelKey: "specSecLabel", valueKey: "specSecVal" },
  { kickerKey: "specRemoteKicker", labelKey: "specRemoteLabel", valueKey: "specRemoteVal" },
  { kickerKey: "specStackKicker", labelKey: "specStackLabel", valueKey: "specStackVal" },
  { kickerKey: "specLicenseKicker", labelKey: "specLicenseLabel", valueKey: "specLicenseVal" },
];

export const FAQ_ITEMS: readonly FaqItem[] = [
  { qKey: "faqQ1", aKey: "faqA1" },
  { qKey: "faqQ2", aKey: "faqA2" },
  { qKey: "faqQ3", aKey: "faqA3" },
  { qKey: "faqQ4", aKey: "faqA4" },
];
