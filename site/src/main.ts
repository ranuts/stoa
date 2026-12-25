import "ranui/style";
import "ranui/button";
import "ranui/card";
import "ranui/theme-switch";
import "ranui/state-dot";
import "ranui/message";
import { initTheme } from "ranui/theme";
import {
  computed,
  createRoot,
  Div,
  Footer,
  For,
  Header,
  Main,
  Section,
  signal,
  Span,
  View,
} from "@alixex/ranview";
import { fetchWithRetry, formatBytes } from "ranuts/utils";

type Lang = "zh" | "en";
type PlatformId = "macos" | "windows" | "linux" | "android" | "ios";

interface PlatformSpec {
  id: PlatformId;
  name: string;
  asset: string;
  category: "desktop" | "mobile";
  descKey: keyof Dict;
  btnKey: keyof Dict;
}

interface ReleaseAssetInfo {
  url: string;
  size: number;
}

interface Dict {
  navReleases: string;
  heroTitle: string;
  heroSub: string;
  allPlatforms: string;
  slimNote: string;
  copy: string;
  copied: string;
  dlTitle: string;
  dlDesc: string;
  tagDesktop: string;
  tagMobile: string;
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
  featTitle: string;
  featDesc: string;
  f1Title: string;
  f1Desc: string;
  f2Title: string;
  f2Desc: string;
  f3Title: string;
  f3Desc: string;
  f4Title: string;
  f4Desc: string;
  docs: string;
  ctaFor: string;
  latestRelease: string;
}

const I18N: Record<Lang, Dict> = {
  zh: {
    navReleases: "发布记录",
    heroTitle: "本地优先的原生 AI 工作台",
    heroSub:
      "一套代码原生覆盖 macOS、Windows、Linux、Android 与 iOS。融合本地 GGUF / MLX 引擎、云端多模型容灾、官方 CLI 子进程与 5G 手机远程控制。",
    allPlatforms: "全部 5 个平台",
    slimNote: "轻量安装包（~14 MB）：首次使用时按需自动安装 llama-server 与语音组件，零冗余占用。",
    copy: "复制",
    copied: "已复制",
    dlTitle: "下载最新版本",
    dlDesc: "所有安装包均托管在 GitHub Releases，支持桌面端独立运行与移动端 5G/局域网远程配对。",
    tagDesktop: "桌面端",
    tagMobile: "移动端",
    descMac: "Apple Silicon (M1–M4) 原生 AppKit，支持 Metal GPU 加速、MLX 与 Seatbelt 沙箱。",
    descWin: "Windows 10 / 11 (x64) 原生客户端，支持 NVIDIA CUDA / Vulkan 本地推理与云端路由。",
    descLinux: "Linux x64 (GTK) 原生桌面端，支持 llama.cpp CUDA/Vulkan 与本地 AI 网关。",
    descAndroid: "arm64-v8a 轻量 APK，扫码配对桌面端，支持 5G 远程对话、高危工具审批与远程控屏。",
    descIos: "iPhone / iPad 原生应用包（未签名 .app 归档），支持通过 Xcode / AltStore / SideStore 自签安装。",
    btnMac: "下载 .dmg 安装包",
    btnWin: "下载 .zip 便携包",
    btnLinux: "下载 .tar.gz 包",
    btnAndroid: "下载 .apk 安装包",
    btnIos: "下载 iOS 归档包",
    featTitle: "核心特性",
    featDesc: "专为高隐私、低延迟的个人 AI 工作流打造。",
    f1Title: "本地 + 云端混合路由",
    f1Desc: "内置 llama.cpp / MLX 本地管理，支持 OpenRouter OAuth、Claude / Codex / Gemini 官方 CLI 与自动容灾切换。",
    f2Title: "5G 手机伴侣 & 远程控屏",
    f2Desc: "局域网直连或自建零闲置成本 Cloudflare 中继，随时用手机发任务、审批高危工具并查看桌面屏幕。",
    f3Title: "安全沙箱与密钥脱敏",
    f3Desc: "macOS Seatbelt 写隔离、HITL 高危命令审批、出站云端自动脱敏与系统钥匙串加密存储。",
    f4Title: "本地 RAG、记忆与语音",
    f4Desc: "支持 PDF/DOCX/代码本地知识库检索（中英混合 BM25 + 向量融合）、跨会话记忆与离线 Whisper 听写。",
    docs: "文档",
    ctaFor: "下载 Stoa ({os})",
    latestRelease: "Latest Release",
  },
  en: {
    navReleases: "Releases",
    heroTitle: "Local-First Native AI Workbench",
    heroSub:
      "One native codebase across macOS, Windows, Linux, Android, and iOS. Combines local GGUF / MLX engines, multi-provider cloud failover, official CLI backends, and 5G mobile remote control.",
    allPlatforms: "All 5 Platforms",
    slimNote: "Slim installer (~14 MB): downloads llama-server & voice runtimes on demand on first use.",
    copy: "Copy",
    copied: "Copied",
    dlTitle: "Download Latest",
    dlDesc: "All binaries are hosted on GitHub Releases with standalone desktop execution and 5G/LAN mobile pairing.",
    tagDesktop: "Desktop",
    tagMobile: "Mobile",
    descMac: "Native Apple Silicon (M1–M4) AppKit app with Metal GPU acceleration, MLX, and Seatbelt sandbox.",
    descWin: "Native Windows 10/11 (x64) app with NVIDIA CUDA / Vulkan local inference and cloud routing.",
    descLinux: "Native Linux x64 (GTK) desktop app with llama.cpp CUDA/Vulkan and local AI gateway.",
    descAndroid: "Slim arm64-v8a APK. Scan QR to pair with Desktop for 5G chat, HITL approvals, and remote screen.",
    descIos: "Native iPhone / iPad app archive (unsigned .app) ready for Xcode, AltStore, or SideStore signing.",
    btnMac: "Download .dmg",
    btnWin: "Download .zip",
    btnLinux: "Download .tar.gz",
    btnAndroid: "Download .apk",
    btnIos: "Download iOS Archive",
    featTitle: "Highlights",
    featDesc: "Built for private, low-latency personal AI workflows.",
    f1Title: "Hybrid Local + Cloud Routing",
    f1Desc: "Managed llama.cpp / MLX local engine plus OpenRouter OAuth, Claude / Codex / Gemini CLIs, and automatic failover.",
    f2Title: "5G Mobile Companion & Remote Screen",
    f2Desc: "Direct LAN or zero-idle-cost Cloudflare Relay to send prompts, approve tools, and control your desktop from anywhere.",
    f3Title: "Sandbox & Outbound Secret Masking",
    f3Desc: "macOS Seatbelt write isolation, HITL high-risk approvals, automatic cloud secret masking, and OS Keychain storage.",
    f4Title: "Local RAG, Memory & Offline Voice",
    f4Desc: "Hybrid BM25 + vector RAG for PDF/DOCX/code, cross-thread memory, and offline Whisper dictation.",
    docs: "Docs",
    ctaFor: "Download Stoa for {os}",
    latestRelease: "Latest Release",
  },
};

const PLATFORMS: readonly PlatformSpec[] = [
  { id: "macos", name: "macOS", asset: "Stoa-macos.dmg", category: "desktop", descKey: "descMac", btnKey: "btnMac" },
  { id: "windows", name: "Windows", asset: "Stoa-windows-x64.zip", category: "desktop", descKey: "descWin", btnKey: "btnWin" },
  { id: "linux", name: "Linux", asset: "Stoa-linux-x64.tar.gz", category: "desktop", descKey: "descLinux", btnKey: "btnLinux" },
  { id: "android", name: "Android", asset: "Stoa-android.apk", category: "mobile", descKey: "descAndroid", btnKey: "btnAndroid" },
  { id: "ios", name: "iOS", asset: "Stoa-ios.zip", category: "mobile", descKey: "descIos", btnKey: "btnIos" },
];

const FEATURES: ReadonlyArray<{ titleKey: keyof Dict; descKey: keyof Dict }> = [
  { titleKey: "f1Title", descKey: "f1Desc" },
  { titleKey: "f2Title", descKey: "f2Desc" },
  { titleKey: "f3Title", descKey: "f3Desc" },
  { titleKey: "f4Title", descKey: "f4Desc" },
];

const RELEASES_BASE = "https://github.com/chaxus/stoa/releases";
const BREW_CMD = "brew install --cask chaxus/stoa/stoa";

function detectOs(): PlatformSpec {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return PLATFORMS[3];
  if (/iphone|ipad|ipod/i.test(ua)) return PLATFORMS[4];
  if (/macintosh|mac os x/i.test(ua)) return PLATFORMS[0];
  if (/windows/i.test(ua)) return PLATFORMS[1];
  if (/linux/i.test(ua)) return PLATFORMS[2];
  return PLATFORMS[0];
}

initTheme();

const detected = detectOs();
const [lang, setLang] = signal<Lang>(
  (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en",
);
const [releaseTag, setReleaseTag] = signal<string>("v0.1.5");
const [releaseDate, setReleaseDate] = signal<string>("");
const [releaseHtmlUrl, setReleaseHtmlUrl] = signal<string>(RELEASES_BASE);
const [liveAssets, setLiveAssets] = signal<Record<string, ReleaseAssetInfo>>({});
const [copiedBrew, setCopiedBrew] = signal<boolean>(false);

const dict = computed<Dict>(() => I18N[lang()]);

function assetDownloadUrl(assetName: string): string {
  const hit = liveAssets()[assetName];
  if (hit) return hit.url;
  const hasLoaded = Object.keys(liveAssets()).length > 0;
  return hasLoaded ? releaseHtmlUrl() : `${RELEASES_BASE}/latest/download/${assetName}`;
}

function assetMetaLabel(assetName: string): string {
  const hit = liveAssets()[assetName];
  if (hit && hit.size > 0) return `${assetName} · ${formatBytes(hit.size)}`;
  return assetName;
}

function copyBrewCommand(): void {
  void navigator.clipboard?.writeText(BREW_CMD).then(() => {
    setCopiedBrew(true);
    setTimeout(() => setCopiedBrew(false), 1600);
  });
}

async function hydrateLatestRelease(): Promise<void> {
  try {
    const res = await fetchWithRetry("https://api.github.com/repos/chaxus/stoa/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      retries: 1,
    });
    if (!res.ok) return;
    const rel = (await res.json()) as {
      tag_name?: string;
      published_at?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    };
    if (rel.tag_name) setReleaseTag(rel.tag_name);
    if (rel.published_at) setReleaseDate(rel.published_at.slice(0, 10));
    if (rel.html_url) setReleaseHtmlUrl(rel.html_url);
    const map: Record<string, ReleaseAssetInfo> = {};
    for (const a of rel.assets ?? []) {
      if (a.name && a.browser_download_url) {
        map[a.name] = { url: a.browser_download_url, size: a.size ?? 0 };
      }
    }
    setLiveAssets(map);
  } catch {
    // Fallback to static latest/download URLs
  }
}

const appRoot = document.getElementById("app");
if (appRoot) {
  createRoot(() => {
    const page = Div()
      .class("stoa-page")
      .children(
        Header()
          .class("stoa-header")
          .children(
            Div()
              .class("stoa-container stoa-nav")
              .children(
                View("a")
                  .class("stoa-brand")
                  .attr("href", "/")
                  .children(
                    View("img").attr("src", "./logo.png").attr("alt", "Stoa"),
                    Span().text("Stoa"),
                  ),
                Div()
                  .class("stoa-nav-right")
                  .children(
                    View("a")
                      .class("stoa-nav-link")
                      .attr("href", () => releaseHtmlUrl())
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text(() => dict().navReleases),
                    View("a")
                      .class("stoa-nav-link")
                      .attr("href", "https://github.com/chaxus/stoa")
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text("GitHub"),
                    View("r-button")
                      .attr("size", "small")
                      .on("click", () => setLang(lang() === "zh" ? "en" : "zh"))
                      .text(() => (lang() === "zh" ? "EN" : "中文")),
                    View("r-theme-switch"),
                  ),
              ),
          ),

        Main()
          .class("stoa-container")
          .children(
            Section()
              .class("stoa-hero")
              .children(
                Div()
                  .class("stoa-version-badge")
                  .children(
                    View("r-state-dot").attr("state", "live"),
                    Span().text(() =>
                      releaseDate()
                        ? `${releaseTag()} · ${releaseDate()}`
                        : `${releaseTag()} · ${dict().latestRelease}`,
                    ),
                  ),
                View("h1")
                  .class("stoa-h1")
                  .text(() => dict().heroTitle),
                View("p")
                  .class("stoa-subtitle")
                  .text(() => dict().heroSub),
                Div()
                  .class("stoa-cta-row")
                  .children(
                    View("a")
                      .class("stoa-cta-link")
                      .attr("href", () => assetDownloadUrl(detected.asset))
                      .children(
                        View("r-button")
                          .attr("type", "primary")
                          .text(() => dict().ctaFor.replace("{os}", detected.name)),
                      ),
                    View("a")
                      .class("stoa-cta-link")
                      .attr("href", "#platforms")
                      .children(
                        View("r-button").text(() => dict().allPlatforms),
                      ),
                  ),
                Div()
                  .class("stoa-hero-meta")
                  .text(() => dict().slimNote),
                Div()
                  .class("stoa-brew-box")
                  .children(
                    View("code").text(BREW_CMD),
                    View("r-button")
                      .attr("size", "small")
                      .on("click", copyBrewCommand)
                      .text(() => (copiedBrew() ? dict().copied : dict().copy)),
                  ),
              ),

            Section()
              .id("platforms")
              .class("stoa-section")
              .children(
                View("h2")
                  .class("stoa-section-title")
                  .text(() => dict().dlTitle),
                View("p")
                  .class("stoa-section-desc")
                  .text(() => dict().dlDesc),
                Div()
                  .class("stoa-grid")
                  .children(
                    For({
                      each: () => PLATFORMS,
                      key: (p) => p.id,
                      render: (p) =>
                        View("r-card")
                          .class(() =>
                            p.id === detected.id ? "stoa-card is-recommended" : "stoa-card",
                          )
                          .children(
                            Div()
                              .class("stoa-card-inner")
                              .children(
                                Div()
                                  .class("stoa-card-head")
                                  .children(
                                    Span().class("stoa-card-title").text(p.name),
                                    Span()
                                      .class(
                                        p.category === "mobile" || p.id === "macos"
                                          ? "stoa-tag is-accent"
                                          : "stoa-tag",
                                      )
                                      .text(() =>
                                        p.category === "mobile"
                                          ? dict().tagMobile
                                          : dict().tagDesktop,
                                      ),
                                  ),
                                View("p")
                                  .class("stoa-card-desc")
                                  .text(() => dict()[p.descKey]),
                                Div()
                                  .class("stoa-card-meta")
                                  .text(() => assetMetaLabel(p.asset)),
                                View("a")
                                  .class("stoa-dl-anchor")
                                  .attr("href", () => assetDownloadUrl(p.asset))
                                  .children(
                                    View("r-button")
                                      .class("stoa-dl-btn")
                                      .attr("type", p.id === detected.id ? "primary" : "default")
                                      .text(() => dict()[p.btnKey]),
                                  ),
                              ),
                          ),
                    }),
                  ),
              ),

            Section()
              .class("stoa-section")
              .children(
                View("h2")
                  .class("stoa-section-title")
                  .text(() => dict().featTitle),
                View("p")
                  .class("stoa-section-desc")
                  .text(() => dict().featDesc),
                Div()
                  .class("stoa-features")
                  .children(
                    For({
                      each: () => FEATURES,
                      key: (f) => f.titleKey,
                      render: (f) =>
                        View("r-card")
                          .class("stoa-feat-card")
                          .children(
                            Div()
                              .class("stoa-feat-inner")
                              .children(
                                View("h3").text(() => dict()[f.titleKey]),
                                View("p").text(() => dict()[f.descKey]),
                              ),
                          ),
                    }),
                  ),
              ),

            Footer()
              .class("stoa-footer")
              .children(
                Div().text("© 2026 Stoa · Built with ranui, ranview & ranuts"),
                Div()
                  .class("stoa-footer-links")
                  .children(
                    View("a")
                      .attr("href", "https://github.com/chaxus/stoa")
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text("GitHub"),
                    View("a")
                      .attr("href", RELEASES_BASE)
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text(() => dict().navReleases),
                    View("a")
                      .attr("href", "https://github.com/chaxus/stoa/blob/main/README.zh-CN.md")
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text(() => dict().docs),
                  ),
              ),
          ),
      )
      .build();

    appRoot.replaceChildren(page);
  });
}

void hydrateLatestRelease();
