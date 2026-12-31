import "@fontsource-variable/ysabeau";
import "@fontsource/newsreader/400-italic.css";
import "ranui/style";
import { getTheme, initTheme, setTheme } from "ranui/theme";
import {
  computed,
  createRoot,
  Div,
  Footer,
  For,
  Header,
  Main,
  Nav,
  Section,
  Show,
  signal,
  Span,
  View,
} from "@alixex/ranview";
import { fetchWithRetry, formatBytes } from "ranuts/utils";
import {
  ALL_PLATFORMS,
  BUILD_GUIDE_URL,
  DEFAULT_TAG,
  DOWNLOADS_PUBLIC,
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
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.59.68-1.11 1.79-.97 2.84 1.04.08 2.09-.52 2.73-1.3z"/></svg>',
  windows:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 5.55 10.35 4.5v7.1H3V5.55zm0 12.9 7.35 1.05v-7.1H3v6.05zm8.25 1.18L21 21v-8.6h-9.75v7.23zm0-15.26V11.6H21V3l-9.75 1.37z"/></svg>',
  linux:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  android:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24a11.46 11.46 0 0 0-8.94 0L5.65 5.67c-.19-.28-.54-.37-.83-.22-.3.16-.42.54-.26.85l1.84 3.18C4.08 10.8 2.5 13.17 2.5 16h19c0-2.83-1.58-5.2-3.9-6.52zM8.5 13.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm7 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z"/></svg>',
  ios:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
};

const THEME_ICONS_SVG =
  '<svg class="ico-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>' +
  '<svg class="ico-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';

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
  const dt = document.documentElement.getAttribute("data-ran-theme") || "";
  if (dt === "dark") return true;
  if (dt === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

function loadSavedLang(): Lang {
  const saved = localStorage.getItem("stoa-lang");
  if (saved === "zh" || saved === "en") return saved;
  return (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
}

initTheme();

const detected = detectOs();
const [lang, setLang] = signal<Lang>(loadSavedLang());
document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
const [isDark, setIsDark] = signal<boolean>(resolveIsDark());
const [releaseTag, setReleaseTag] = signal<string>(DEFAULT_TAG);
const [releaseDate, setReleaseDate] = signal<string>("");
const [releaseHtmlUrl, setReleaseHtmlUrl] = signal<string>(RELEASES_BASE);
const [liveAssets, setLiveAssets] = signal<Record<string, ReleaseAssetInfo>>({});
const [assetsLoaded, setAssetsLoaded] = signal<boolean>(false);

const dict = computed<Dict>(() => I18N[lang()]);

function toggleTheme(): void {
  const darkNow = resolveIsDark();
  const next = darkNow ? "light" : "dark";
  setTheme(next);
  setIsDark(!darkNow);
}

const themeObserver = new MutationObserver(() => setIsDark(resolveIsDark()));
themeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-ran-theme", "theme"],
});
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (!getTheme() || getTheme() === "system") setIsDark(resolveIsDark());
});

/** The latest release may already have a file that this build of the site does not know of. */
const hasPackage = (p: PlatformSpec): boolean => p.released || Boolean(liveAssets()[p.asset]);

function assetDownloadUrl(p: PlatformSpec): string {
  const hit = liveAssets()[p.asset];
  if (hit) return hit.url;
  if (!p.released) return BUILD_GUIDE_URL;
  return assetsLoaded() ? releaseHtmlUrl() : `${RELEASES_BASE}/latest/download/${p.asset}`;
}

function assetSizeLabel(assetName: string): string {
  const hit = liveAssets()[assetName];
  return hit && hit.size > 0 ? formatBytes(hit.size) : "";
}

async function hydrateLatestRelease(): Promise<void> {
  try {
    const res = await fetchWithRetry("https://api.github.com/repos/chaxus/stoa/releases/latest", {
      init: { headers: { Accept: "application/vnd.github+json" } },
      attempts: 2,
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
    // static fallback
  }
}

function renderFolioRow(p: PlatformSpec) {
  const isCurrent = p.id === detected.id;
  const action = DOWNLOADS_PUBLIC
    ? View("a")
        .class("folio-action")
        .attr("href", () => assetDownloadUrl(p))
        .text(() => {
          if (!hasPackage(p)) return dict().buildFromSource;
          if (assetsLoaded() && !liveAssets()[p.asset]) return dict().viewRelease;
          return `↓ ${p.format}`;
        })
    : Span().class("folio-soon").text(() => dict().notPublicShort);
  return Div()
    .class(isCurrent ? "folio-row is-current" : "folio-row")
    .children(
      Div()
        .class("folio-left")
        .children(
          Span().class("folio-ico").unsafeHtml(OS_SVG[p.id]),
          Div().children(
            Div()
              .class("folio-name")
              .children(
                Span().text(p.name),
                Show({
                  when: () => isCurrent,
                  children: () => Span().class("folio-cur-dot"),
                }),
              ),
            Div().class("folio-arch").text(p.arch),
          ),
        ),
      Div().children(
        Div()
          .class("folio-desc")
          .text(() => dict()[p.descKey]),
        Div()
          .class("folio-file")
          .text(() => {
            const sz = assetSizeLabel(p.asset);
            return sz ? `${p.asset} · ${sz}` : p.asset;
          }),
      ),
      action,
    );
}

const appRoot = document.getElementById("app");
if (appRoot) {
  createRoot(() => {
    const page = Div().children(
      Header()
        .class("site-header")
        .children(
          Div()
            .class("c-bar")
            .children(
              View("a")
                .class("c-brand")
                .attr("href", "/")
                .children(
                  View("img").attr("src", "/favicon.svg").attr("alt", "Stoa"),
                  Span().text("Stoa"),
                ),
              Div()
                .class("c-nav-wrap")
                .children(
                  Nav()
                    .class("c-nav")
                    .children(
                      View("a")
                        .attr("href", "/")
                        .text(() => (lang() === "zh" ? "网页版" : "Web App")),
                      Show({
                        when: () => DOWNLOADS_PUBLIC,
                        children: () =>
                          View("a")
                            .class("c-hide-sm")
                            .attr("href", () => releaseHtmlUrl())
                            .attr("target", "_blank")
                            .attr("rel", "noreferrer")
                            .text(() => dict().navReleases),
                      }),
                      View("a")
                        .class("is-mono c-hide-sm")
                        .attr("href", "/llms.txt")
                        .text("llms.txt"),
                      Show({
                        when: () => DOWNLOADS_PUBLIC,
                        children: () =>
                          View("a")
                            .class("c-hide-sm")
                            .attr("href", REPO_URL)
                            .attr("target", "_blank")
                            .attr("rel", "noreferrer")
                            .text("GitHub"),
                      }),
                    ),
                  Div()
                    .class("c-tools")
                    .children(
                      View("button")
                        .class("c-lang-btn")
                        .attr("type", "button")
                        .attr("aria-label", () => (lang() === "zh" ? "Switch to English" : "切换中文"))
                        .on("click", () => {
                          const next: Lang = lang() === "zh" ? "en" : "zh";
                          setLang(next);
                          localStorage.setItem("stoa-lang", next);
                          document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
                        })
                        .text(() => (lang() === "zh" ? "EN" : "中")),
                      View("button")
                        .class("c-ico-btn c-theme-btn")
                        .attr("type", "button")
                        .attr("aria-label", () =>
                          lang() === "zh" ? "切换明暗主题" : "Toggle color theme",
                        )
                        .on("click", toggleTheme)
                        .unsafeHtml(THEME_ICONS_SVG),
                    ),
                ),
            ),
        ),

      Main()
        .class("spine")
        .children(
          Section()
            .class("hero")
            .children(
              Div()
                .class("kicker")
                .children(
                  Span().class("live-dot"),
                  Span().text(() =>
                    releaseDate()
                      ? `${releaseTag()} · ${releaseDate()} · ${dict().eyebrow}`
                      : `${releaseTag()} · ${dict().eyebrow}`,
                  ),
                ),
              View("h1")
                .class("hero-h1")
                .children(
                  Span().text(() => dict().heroTitlePre),
                  View("em").text(() => dict().heroTitleItalic),
                ),
              View("p")
                .class("hero-sub")
                .text(() => dict().heroSub),
              Div()
                .class("cta-row")
                .children(
                  Show({
                    when: () => DOWNLOADS_PUBLIC,
                    children: () =>
                      View("a")
                        .class("btn-ink")
                        .attr("href", () => assetDownloadUrl(detected))
                        .children(
                          Span().unsafeHtml(OS_SVG[detected.id]),
                          Span().text(() => {
                            if (!hasPackage(detected)) return `${detected.name} · ${dict().buildFromSource}`;
                            const sz = assetSizeLabel(detected.asset);
                            const base = dict().ctaFor.replace("{os}", detected.name);
                            return sz ? `${base} · ${sz}` : base;
                          }),
                        ),
                  }),
                  View("a")
                    .class(DOWNLOADS_PUBLIC ? "btn-quiet" : "btn-ink")
                    .attr("href", "/")
                    .text(() => (lang() === "zh" ? "打开网页版 →" : "Open Web App →")),
                ),
              Div()
                .class("hero-note")
                .text(() => (DOWNLOADS_PUBLIC ? dict().slimNote : dict().dlNotPublic)),
            ),

          Div()
            .class("plate")
            .children(
              View("img")
                .class("plate-img")
                .attr("width", "1440")
                .attr("height", "900")
                .attr("src", () =>
                  isDark() ? "/download/screenshot-dark.png" : "/download/screenshot-light.png",
                )
                .attr("alt", "Stoa Local-First Native AI Workbench"),
              Div()
                .class("plate-cap")
                .children(
                  Span().text(() => dict().stageCaption),
                  Span().text(() => releaseTag()),
                ),
            ),

          Section()
            .id("downloads")
            .class("section")
            .children(
              Div().class("section-kicker").text(() => dict().dlIndex),
              View("h2").class("section-h2").text(() => dict().dlTitle),
              View("p").class("section-desc").text(() => (DOWNLOADS_PUBLIC ? dict().dlDesc : dict().dlNotPublic)),
              Div().class("folio-group").text(() => dict().groupDesktop),
              Div()
                .class("folio-list")
                .children(
                  For({
                    each: () => DESKTOP_PLATFORMS,
                    key: (p) => p.id,
                    render: renderFolioRow,
                  }),
                ),
              Div().class("folio-group").text(() => dict().groupMobile),
              Div()
                .class("folio-list")
                .children(
                  For({
                    each: () => MOBILE_PLATFORMS,
                    key: (p) => p.id,
                    render: renderFolioRow,
                  }),
                ),
            ),

          Section()
            .id("specs")
            .class("section")
            .children(
              Div().class("section-kicker").text(() => dict().specIndex),
              View("h2").class("section-h2").text(() => dict().specTitle),
              View("dl")
                .class("spec-grid")
                .children(
                  For({
                    each: () => SPEC_ROWS,
                    key: (r) => r.labelKey,
                    render: (r) =>
                      Div()
                        .class("spec-row")
                        .children(
                          View("dt").class("spec-dt").text(() => dict()[r.labelKey]),
                          View("dd").class("spec-dd").text(() => dict()[r.valueKey]),
                        ),
                  }),
                ),
              Div()
                .class("faq-list")
                .children(
                  For({
                    each: () => FAQ_ITEMS,
                    key: (f) => f.qKey,
                    render: (f, idx) =>
                      View("details")
                        .class("faq-item")
                        .boolAttr("open", () => idx() === 0)
                        .children(
                          View("summary").text(() => dict()[f.qKey]),
                          View("p").class("faq-body").text(() => dict()[f.aKey]),
                        ),
                  }),
                ),
            ),

          Footer()
            .class("site-footer")
            .children(
              Div().text("© 2026 Stoa · MIT · ranui / ranview / ranuts"),
              Div()
                .class("footer-links")
                .children(
                  View("a").attr("href", "/").text("web"),
                  Show({
                    when: () => DOWNLOADS_PUBLIC,
                    children: () =>
                      View("a").attr("href", REPO_URL).attr("target", "_blank").attr("rel", "noreferrer").text("github"),
                  }),
                  Show({
                    when: () => DOWNLOADS_PUBLIC,
                    children: () =>
                      View("a").attr("href", RELEASES_BASE).attr("target", "_blank").attr("rel", "noreferrer").text("releases"),
                  }),
                  View("a").attr("href", "/llms.txt").text("llms.txt"),
                  View("a").attr("href", "/releases.json").text("releases.json"),
                ),
            ),
        ),
    ).build();

    appRoot.replaceChildren(page);
  });
}

if (DOWNLOADS_PUBLIC) void hydrateLatestRelease();
