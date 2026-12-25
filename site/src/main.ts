import "@fontsource/newsreader/400-italic.css";
import "@fontsource/newsreader/500.css";
import "ranui/style";
import "ranui/state-dot";
import { getTheme, initTheme, setTheme, type RanThemeName } from "ranui/theme";
import {
  computed,
  createRoot,
  Div,
  Footer,
  For,
  Header,
  Main,
  Section,
  Show,
  signal,
  Span,
  View,
} from "@alixex/ranview";
import { fetchWithRetry, formatBytes } from "ranuts/utils";
import {
  ALL_PLATFORMS,
  BREW_CMD,
  DEFAULT_TAG,
  DESKTOP_PLATFORMS,
  FAQ_ITEMS,
  I18N,
  MOBILE_PLATFORMS,
  RELEASES_BASE,
  REPO_URL,
  SPEC_ROWS,
  type Dict,
  type Lang,
  type PlatformId,
  type PlatformSpec,
} from "./content";

interface ReleaseAssetInfo {
  url: string;
  size: number;
}

const OS_SVG: Record<PlatformId, string> = {
  macos:
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.59.68-1.11 1.79-.97 2.84 1.04.08 2.09-.52 2.73-1.3z"/></svg>',
  windows:
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 5.55 10.35 4.5v7.1H3V5.55zm0 12.9 7.35 1.05v-7.1H3v6.05zm8.25 1.18L21 21v-8.6h-9.75v7.23zm0-15.26V11.6H21V3l-9.75 1.37z"/></svg>',
  linux:
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  android:
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24a11.46 11.46 0 0 0-8.94 0L5.65 5.67c-.19-.28-.54-.37-.83-.22-.3.16-.42.54-.26.85l1.84 3.18C4.08 10.8 2.5 13.17 2.5 16h19c0-2.83-1.58-5.2-3.9-6.52zM8.5 13.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm7 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z"/></svg>',
  ios:
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
};

const ARROW_DOWN_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><polyline points="19 12 12 19 5 12"/></svg>';

const THEME_SVG: Record<"light" | "dark" | "system", string> = {
  light:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
  dark:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  system:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor"/></svg>',
};

function detectOs(): PlatformSpec {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return ALL_PLATFORMS[3];
  if (/iphone|ipad|ipod/i.test(ua)) return ALL_PLATFORMS[4];
  if (/macintosh|mac os x/i.test(ua)) return ALL_PLATFORMS[0];
  if (/windows/i.test(ua)) return ALL_PLATFORMS[1];
  if (/linux/i.test(ua)) return ALL_PLATFORMS[2];
  return ALL_PLATFORMS[0];
}

function resolveIsDark(): boolean {
  const dt = document.documentElement.getAttribute("data-theme") || "";
  if (dt === "dark") return true;
  if (dt === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

initTheme();

const detected = detectOs();
const [lang, setLang] = signal<Lang>(
  (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en",
);
const [themeMode, setThemeMode] = signal<"light" | "dark" | "system">(
  (getTheme() as "light" | "dark" | "system" | undefined) ?? "system",
);
const [isDark, setIsDark] = signal<boolean>(resolveIsDark());

function cycleTheme(): void {
  const cur = themeMode();
  const next: RanThemeName = cur === "system" ? "light" : cur === "light" ? "dark" : "system";
  setTheme(next);
  setThemeMode(next as "light" | "dark" | "system");
  setIsDark(resolveIsDark());
}

function themeLabel(): string {
  const m = themeMode();
  if (lang() === "zh") {
    return m === "dark" ? "深色主题" : m === "light" ? "浅色主题" : "跟随系统";
  }
  return m === "dark" ? "Dark theme" : m === "light" ? "Light theme" : "System theme";
}
const [releaseTag, setReleaseTag] = signal<string>(DEFAULT_TAG);
const [releaseDate, setReleaseDate] = signal<string>("");
const [releaseHtmlUrl, setReleaseHtmlUrl] = signal<string>(RELEASES_BASE);
const [liveAssets, setLiveAssets] = signal<Record<string, ReleaseAssetInfo>>({});
const [assetsLoaded, setAssetsLoaded] = signal<boolean>(false);
const [copiedBrew, setCopiedBrew] = signal<boolean>(false);

const dict = computed<Dict>(() => I18N[lang()]);

const themeObserver = new MutationObserver(() => setIsDark(resolveIsDark()));
themeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme", "class"],
});
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
  setIsDark(resolveIsDark());
});

function assetDownloadUrl(assetName: string): string {
  const hit = liveAssets()[assetName];
  if (hit) return hit.url;
  return assetsLoaded() ? releaseHtmlUrl() : `${RELEASES_BASE}/latest/download/${assetName}`;
}

function assetSizeLabel(assetName: string): string {
  const hit = liveAssets()[assetName];
  return hit && hit.size > 0 ? formatBytes(hit.size) : "";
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
    setAssetsLoaded(true);
  } catch {
    // fallback to static URLs
  }
}

function renderPlatformRow(p: PlatformSpec) {
  const isCurrent = p.id === detected.id;
  return Div()
    .class(isCurrent ? "stoa-row is-current" : "stoa-row")
    .children(
      Div()
        .class("stoa-row-os")
        .children(
          Div().class("stoa-os-badge").unsafeHtml(OS_SVG[p.id]),
          Div().children(
            Div()
              .class("stoa-os-name-line")
              .children(
                Span().class("stoa-os-name").text(p.name),
                Show({
                  when: () => isCurrent,
                  children: () => Span().class("stoa-rec-chip").text(() => dict().recommended),
                }),
              ),
            Div().class("stoa-os-arch").text(`${p.arch} · ${p.format}`),
          ),
        ),
      Div().children(
        Div()
          .class("stoa-row-desc")
          .text(() => dict()[p.descKey]),
        Div()
          .class("stoa-row-file")
          .text(() => {
            const sz = assetSizeLabel(p.asset);
            return sz ? `${p.asset} · ${sz}` : p.asset;
          }),
      ),
      View("a")
        .class("stoa-row-cta")
        .attr("href", () => assetDownloadUrl(p.asset))
        .children(
          Span().text(() => {
            if (assetsLoaded() && !liveAssets()[p.asset]) return dict().viewRelease;
            return dict()[p.btnKey];
          }),
          Span().unsafeHtml(ARROW_DOWN_SVG),
        ),
    );
}

const appRoot = document.getElementById("app");
if (appRoot) {
  createRoot(() => {
    const page = Div()
      .class("stoa-shell")
      .children(
        Header()
          .class("stoa-header")
          .children(
            Div()
              .class("stoa-nav")
              .children(
                View("a")
                  .class("stoa-brand")
                  .attr("href", "/")
                  .children(
                    View("img").attr("src", "./logo.png").attr("alt", "Stoa"),
                    Span().text("Stoa"),
                    Span().class("stoa-ver-tag").text(() => releaseTag()),
                  ),
                Div()
                  .class("stoa-nav-right")
                  .children(
                    View("a")
                      .class("stoa-nav-link stoa-hide-sm")
                      .attr("href", () => releaseHtmlUrl())
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text(() => dict().navReleases),
                    View("a")
                      .class("stoa-nav-link stoa-nav-mono stoa-hide-sm")
                      .attr("href", "/llms.txt")
                      .text("llms.txt"),
                    View("a")
                      .class("stoa-nav-link stoa-hide-sm")
                      .attr("href", REPO_URL)
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .text("GitHub"),
                    View("span").class("stoa-nav-sep stoa-hide-sm"),
                    Div()
                      .class("stoa-nav-tools")
                      .children(
                        View("button")
                          .class("stoa-tool-btn")
                          .attr("type", "button")
                          .attr("aria-label", () => (lang() === "zh" ? "Switch to English" : "切换为中文"))
                          .on("click", () => setLang(lang() === "zh" ? "en" : "zh"))
                          .text(() => (lang() === "zh" ? "EN" : "中")),
                        View("button")
                          .class("stoa-tool-btn is-icon")
                          .attr("type", "button")
                          .attr("title", themeLabel)
                          .attr("aria-label", themeLabel)
                          .on("click", cycleTheme)
                          .unsafeHtml(() => THEME_SVG[themeMode()]),
                      ),
                  ),
              ),
          ),

        Div()
          .class("stoa-frame")
          .children(
            Main()
              .class("stoa-inner")
              .children(
                Section()
                  .class("stoa-hero")
                  .children(
                    Div()
                      .class("stoa-eyebrow")
                      .children(
                        View("r-state-dot").attr("state", "live"),
                        Span().text(() =>
                          releaseDate()
                            ? `${dict().eyebrow} · ${releaseTag()} (${releaseDate()})`
                            : `${dict().eyebrow} · ${releaseTag()}`,
                        ),
                      ),
                    View("h1")
                      .class("stoa-h1")
                      .children(
                        Span().text(() => dict().heroTitlePre),
                        Span().class("stoa-h1-serif").text(() => dict().heroTitleItalic),
                      ),
                    View("p")
                      .class("stoa-sub")
                      .text(() => dict().heroSub),
                    Div()
                      .class("stoa-actions")
                      .children(
                        View("a")
                          .class("stoa-btn-cta")
                          .attr("href", () => assetDownloadUrl(detected.asset))
                          .children(
                            Span().unsafeHtml(OS_SVG[detected.id]),
                            Span().text(() => {
                              const sz = assetSizeLabel(detected.asset);
                              const base = dict().ctaFor.replace("{os}", detected.name);
                              return sz ? `${base} · ${sz}` : base;
                            }),
                          ),
                        Div()
                          .class("stoa-brew")
                          .children(
                            Span().class("stoa-brew-prefix").text("$"),
                            View("code").text(BREW_CMD),
                            View("button")
                              .class("stoa-copy")
                              .attr("type", "button")
                              .on("click", copyBrewCommand)
                              .text(() => (copiedBrew() ? dict().copied : dict().copy)),
                          ),
                      ),
                    Div()
                      .class("stoa-meta-line")
                      .text(() => dict().slimNote),
                    Div()
                      .class("stoa-stage")
                      .children(
                        Div()
                          .class("stoa-stage-bar")
                          .children(
                            Div()
                              .class("stoa-dots")
                              .children(
                                Span().class("stoa-dot"),
                                Span().class("stoa-dot"),
                                Span().class("stoa-dot"),
                              ),
                            Span()
                              .class("stoa-stage-caption")
                              .text(() => dict().stageCaption),
                            Span().class("stoa-stage-caption").text(() => releaseTag()),
                          ),
                        View("img")
                          .class("stoa-stage-img")
                          .attr("src", () =>
                            isDark() ? "./screenshot-dark.png" : "./screenshot-light.png",
                          )
                          .attr("alt", "Stoa Local-First Native AI Workbench"),
                      ),
                  ),

                Section()
                  .id("downloads")
                  .class("stoa-band")
                  .children(
                    Div().class("stoa-index").text(() => dict().dlIndex),
                    View("h2").class("stoa-h2").text(() => dict().dlTitle),
                    View("p").class("stoa-band-desc").text(() => dict().dlDesc),
                    Div().class("stoa-group-head").text(() => dict().groupDesktop),
                    Div()
                      .class("stoa-matrix")
                      .children(
                        For({
                          each: () => DESKTOP_PLATFORMS,
                          key: (p) => p.id,
                          render: renderPlatformRow,
                        }),
                      ),
                    Div().class("stoa-group-head").text(() => dict().groupMobile),
                    Div()
                      .class("stoa-matrix")
                      .children(
                        For({
                          each: () => MOBILE_PLATFORMS,
                          key: (p) => p.id,
                          render: renderPlatformRow,
                        }),
                      ),
                  ),

                Section()
                  .id("specs")
                  .class("stoa-band")
                  .children(
                    Div().class("stoa-index").text(() => dict().specIndex),
                    View("h2").class("stoa-h2").text(() => dict().specTitle),
                    Div()
                      .class("stoa-two-col")
                      .children(
                        View("dl")
                          .class("stoa-spec-list")
                          .children(
                            For({
                              each: () => SPEC_ROWS,
                              key: (r) => r.labelKey,
                              render: (r) =>
                                Div()
                                  .class("stoa-spec-item")
                                  .children(
                                    View("dt").class("stoa-spec-dt").text(() => dict()[r.labelKey]),
                                    View("dd").class("stoa-spec-dd").text(() => dict()[r.valueKey]),
                                  ),
                            }),
                          ),
                        Div()
                          .class("stoa-faq-list")
                          .children(
                            For({
                              each: () => FAQ_ITEMS,
                              key: (f) => f.qKey,
                              render: (f, idx) =>
                                View("details")
                                  .class("stoa-faq-item")
                                  .boolAttr("open", () => idx() === 0)
                                  .children(
                                    View("summary").text(() => dict()[f.qKey]),
                                    View("p").class("stoa-faq-body").text(() => dict()[f.aKey]),
                                  ),
                            }),
                          ),
                      ),
                    Div()
                      .class("stoa-agent-strip")
                      .children(
                        Span().text(() => dict().agentBarLabel),
                        Div()
                          .class("stoa-agent-links")
                          .children(
                            View("a").class("stoa-agent-pill").attr("href", "/llms.txt").text("/llms.txt"),
                            View("a").class("stoa-agent-pill").attr("href", "/releases.json").text("/releases.json"),
                            View("a").class("stoa-agent-pill").attr("href", "/sitemap.xml").text("/sitemap.xml"),
                          ),
                      ),
                  ),

                Footer()
                  .class("stoa-footer")
                  .children(
                    Div().text("© 2026 Stoa · MIT License · Built with ranui, ranview & ranuts"),
                    Div()
                      .class("stoa-footer-links")
                      .children(
                        View("a").attr("href", REPO_URL).attr("target", "_blank").attr("rel", "noreferrer").text("GitHub"),
                        View("a").attr("href", RELEASES_BASE).attr("target", "_blank").attr("rel", "noreferrer").text(() => dict().navReleases),
                        View("a").attr("href", "/llms.txt").text("llms.txt"),
                        View("a").attr("href", "/releases.json").text("releases.json"),
                        View("a").attr("href", `${REPO_URL}/blob/main/README.zh-CN.md`).attr("target", "_blank").attr("rel", "noreferrer").text(() => dict().navDocs),
                      ),
                  ),
              ),
          ),
      )
      .build();

    appRoot.replaceChildren(page);
  });
}

void hydrateLatestRelease();
