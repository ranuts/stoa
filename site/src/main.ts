import "@fontsource-variable/ysabeau";
import "@fontsource/newsreader/400-italic.css";
import "ranui/style";
import { initTheme, setTheme } from "ranui/theme";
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
import {
  ATMOSPHERES,
  ATMOSPHERE_ORDER,
  STORAGE_ATMO_KEY,
  loadAtmosphere,
  mountStoaScene,
  type AtmosphereId,
} from "./stoa-scene";

interface ReleaseAssetInfo {
  url: string;
  size: number;
}

const STORAGE_LANG_KEY = "stoa-lang";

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

function detectOs(): PlatformSpec {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return ALL_PLATFORMS[3];
  if (/iphone|ipad|ipod/i.test(ua)) return ALL_PLATFORMS[4];
  if (/macintosh|mac os x/i.test(ua)) return ALL_PLATFORMS[0];
  if (/windows/i.test(ua)) return ALL_PLATFORMS[1];
  if (/linux/i.test(ua)) return ALL_PLATFORMS[2];
  return ALL_PLATFORMS[0];
}

function loadSavedLang(): Lang {
  const saved = localStorage.getItem(STORAGE_LANG_KEY);
  if (saved === "zh" || saved === "en") return saved;
  return (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
}

initTheme();

const initialAtmo = loadAtmosphere();
document.documentElement.setAttribute("data-stoa-atmo", initialAtmo);
setTheme(ATMOSPHERES[initialAtmo].isDark ? "dark" : "light");

const canvasEl = document.getElementById("stoa-canvas") as HTMLCanvasElement | null;
const scene = canvasEl ? mountStoaScene(canvasEl, initialAtmo) : null;
scene?.setSubdued(true);

const detected = detectOs();
const [lang, setLang] = signal<Lang>(loadSavedLang());
const [atmo, setAtmo] = signal<AtmosphereId>(initialAtmo);
const [releaseTag, setReleaseTag] = signal<string>(DEFAULT_TAG);
const [releaseDate, setReleaseDate] = signal<string>("");
const [releaseHtmlUrl, setReleaseHtmlUrl] = signal<string>(RELEASES_BASE);
const [liveAssets, setLiveAssets] = signal<Record<string, ReleaseAssetInfo>>({});
const [assetsLoaded, setAssetsLoaded] = signal<boolean>(false);
const [copiedBrew, setCopiedBrew] = signal<boolean>(false);

document.documentElement.lang = lang() === "zh" ? "zh-CN" : "en";
const dict = computed<Dict>(() => I18N[lang()]);
const isDark = computed<boolean>(() => ATMOSPHERES[atmo()].isDark);

function switchAtmosphere(next: AtmosphereId): void {
  setAtmo(next);
  localStorage.setItem(STORAGE_ATMO_KEY, next);
  document.documentElement.setAttribute("data-stoa-atmo", next);
  setTheme(ATMOSPHERES[next].isDark ? "dark" : "light");
  scene?.setAtmosphere(next);
}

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
    // static fallback
  }
}

function renderChamber(p: PlatformSpec, indexLabel: string) {
  const isCurrent = p.id === detected.id;
  return Div()
    .class(isCurrent ? "chamber is-current" : "chamber")
    .children(
      Div().children(
        Div()
          .class("chamber-top")
          .children(
            Span()
              .class("chamber-idx")
              .children(Span().class("chamber-square"), Span().text(indexLabel)),
            Span().class("chamber-ico").unsafeHtml(OS_SVG[p.id]),
          ),
        Div().class("chamber-name").text(p.name),
        Div().class("chamber-arch").text(p.arch),
        Div().class("chamber-desc").text(() => dict()[p.descKey]),
      ),
      Div()
        .class("chamber-foot")
        .children(
          Span()
            .class("chamber-file")
            .text(() => {
              const sz = assetSizeLabel(p.asset);
              return sz ? `${p.asset} · ${sz}` : p.asset;
            }),
          View("a")
            .class("chamber-btn")
            .attr("href", () => assetDownloadUrl(p.asset))
            .text(() => {
              if (assetsLoaded() && !liveAssets()[p.asset]) return dict().viewRelease;
              return `↓ ${p.format}`;
            }),
        ),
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
                  Span().text("STOA"),
                ),
              Div()
                .class("c-nav-wrap")
                .children(
                  Nav()
                    .class("c-nav")
                    .children(
                      View("a")
                        .attr("href", "/")
                        .text(() => (lang() === "zh" ? "柱廊网页版" : "Web Portico")),
                      View("a")
                        .class("c-hide-sm")
                        .attr("href", () => releaseHtmlUrl())
                        .attr("target", "_blank")
                        .attr("rel", "noreferrer")
                        .text(() => dict().navReleases),
                      View("a")
                        .class("is-mono c-hide-sm")
                        .attr("href", "/llms.txt")
                        .text("llms.txt"),
                      View("a")
                        .class("c-hide-sm")
                        .attr("href", REPO_URL)
                        .attr("target", "_blank")
                        .attr("rel", "noreferrer")
                        .text("GitHub"),
                    ),
                  Div()
                    .class("c-atmo-group")
                    .children(
                      For({
                        each: () => ATMOSPHERE_ORDER,
                        key: (id) => id,
                        render: (id) =>
                          View("button")
                            .class(() => (atmo() === id ? "c-atmo-btn active" : "c-atmo-btn"))
                            .attr("type", "button")
                            .on("click", () => switchAtmosphere(id))
                            .text(() =>
                              lang() === "zh" ? ATMOSPHERES[id].labelZh : ATMOSPHERES[id].labelEn,
                            ),
                      }),
                      View("button")
                        .class("c-atmo-btn")
                        .attr("type", "button")
                        .on("click", () => {
                          const next: Lang = lang() === "zh" ? "en" : "zh";
                          setLang(next);
                          localStorage.setItem(STORAGE_LANG_KEY, next);
                          document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
                        })
                        .text(() => (lang() === "zh" ? "EN" : "中")),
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
              View("p").class("hero-sub").text(() => dict().heroSub),
              Div()
                .class("cta-row")
                .children(
                  View("a")
                    .class("btn-ink")
                    .attr("href", () => assetDownloadUrl(detected.asset))
                    .children(
                      Span().unsafeHtml(OS_SVG[detected.id]),
                      Span().text(() => {
                        const sz = assetSizeLabel(detected.asset);
                        const base = dict().ctaFor.replace("{os}", detected.name);
                        return sz ? `${base} · ${sz}` : base;
                      }),
                    ),
                  View("a")
                    .class("btn-quiet")
                    .attr("href", "/")
                    .text(() => (lang() === "zh" ? "进入网页柱廊 →" : "Enter Web Portico →")),
                ),
              Div()
                .class("brew-line")
                .children(
                  Span().text("$"),
                  View("code").text(BREW_CMD),
                  View("button")
                    .class("brew-copy")
                    .attr("type", "button")
                    .on("click", copyBrewCommand)
                    .text(() => (copiedBrew() ? dict().copied : dict().copy)),
                ),
              Div().class("hero-note").text(() => dict().slimNote),
            ),

          Section()
            .id("downloads")
            .class("section")
            .children(
              Div()
                .class("section-head")
                .children(
                  Div().children(
                    Div().class("section-kicker").text(() => dict().dlIndex),
                    View("h2").class("section-h2").text(() => dict().dlTitle),
                    View("p").class("section-desc").text(() => dict().dlDesc),
                  ),
                ),
              Div().class("blueprint-group-label").text(() => dict().groupDesktop),
              Div()
                .class("blueprint-grid cols-3")
                .children(
                  For({
                    each: () => DESKTOP_PLATFORMS,
                    key: (p) => p.id,
                    render: (p, idx) => renderChamber(p, `0${idx() + 1}`),
                  }),
                ),
              Div().class("blueprint-group-label").text(() => dict().groupMobile),
              Div()
                .class("blueprint-grid cols-2")
                .children(
                  For({
                    each: () => MOBILE_PLATFORMS,
                    key: (p) => p.id,
                    render: (p, idx) => renderChamber(p, `0${idx() + 4}`),
                  }),
                ),
            ),

          Div()
            .class("plate")
            .children(
              View("img")
                .class("plate-img")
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
            .id("specs")
            .class("monograph-sheet")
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
              Div().text("© 2026 Stoa · MIT · ranui / ranview / ranuts / ranlexer"),
              Div()
                .class("footer-links")
                .children(
                  View("a").attr("href", "/").text("portico"),
                  View("a").attr("href", REPO_URL).attr("target", "_blank").attr("rel", "noreferrer").text("github"),
                  View("a").attr("href", RELEASES_BASE).attr("target", "_blank").attr("rel", "noreferrer").text("releases"),
                  View("a").attr("href", "/llms.txt").text("llms.txt"),
                  View("a").attr("href", "/releases.json").text("releases.json"),
                ),
            ),
        ),
    ).build();

    appRoot.replaceChildren(page);
  });
}

void hydrateLatestRelease();
