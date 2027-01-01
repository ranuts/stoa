#!/usr/bin/env bun
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateQrMatrix } from "../../stoa/src/qr";
import {
  ALL_PLATFORMS,
  ANDROID_APK_URL,
  BUILD_GUIDE_URL,
  DEFAULT_TAG,
  DEFAULT_VERSION,
  DOWNLOADS_PUBLIC,
  FAQ_ITEMS,
  I18N,
  RELEASED_PLATFORMS,
  RELEASES_BASE,
  REPO_URL,
  SITE_ORIGIN,
  SPEC_ROWS,
} from "../src/content";

const siteDir = path.resolve(import.meta.dir, "..");
const distDir = path.join(siteDir, "dist");
const downloadDistDir = path.join(distDir, "download");
const publicDir = path.join(siteDir, "public");

// App updates live at /ota/* in a Worker of their own. Until that one runs, they are part of
// the site that is live now, and deploying this build would remove them.
if (process.argv.includes("--for-deploy")) {
  const feed = await fetch(`${SITE_ORIGIN}/ota/latest.json`, { cache: "no-store" }).catch(() => null);
  if (!feed?.ok || feed.headers.get("x-stoa-feed") !== "ota") {
    console.error("✗ Deploy blocked: /ota/ is not served by the stoa-ota Worker, so app updates would stop.");
    console.error("  Publish an update first: the \"Publish app update\" workflow, or `bun scripts/publish-ota.ts`.");
    process.exit(1);
  }
}

/** Bun would embed every font in the stylesheet; `publishFonts` serves them as files instead. */
const bundleOptions: Partial<Bun.BuildConfig> = {
  target: "browser",
  minify: true,
  external: ["*.woff2", "*.woff"],
};

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(downloadDistDir, { recursive: true });

// 1. Build structured JSON-LD (SoftwareApplication + FAQPage) for SEO & GEO
const en = I18N.en;
const today = new Date().toISOString().slice(0, 10);

const softwareJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Stoa",
  alternateName: "Stoa Local-First AI Workbench",
  url: `${SITE_ORIGIN}/`,
  ...(DOWNLOADS_PUBLIC ? { downloadUrl: `${SITE_ORIGIN}/download`, codeRepository: REPO_URL } : {}),
  softwareVersion: DEFAULT_VERSION,
  datePublished: today,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux, Android, iOS, Web",
  license: "https://opensource.org/licenses/MIT",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  screenshot: `${SITE_ORIGIN}/screenshot-dark.png`,
  description: en.heroSub,
};

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ_ITEMS.map((item) => ({
    "@type": "Question",
    name: en[item.qKey],
    acceptedAnswer: { "@type": "Answer", text: en[item.aKey] },
  })),
};

const workbenchJsonLdBlock = `<script type="application/ld+json">${JSON.stringify(softwareJsonLd)}</script>`;
const jsonLdBlock = [
  workbenchJsonLdBlock,
  `<script type="application/ld+json">${JSON.stringify(faqJsonLd)}</script>`,
].join("\n  ");

function esc(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

// 2. Bundle Web-Native Stoa Workbench for `/` (zero nsh.wasm overhead, real DOM, real <a> links, instant SSR)
console.log("==> Building Web-Native Stoa Workbench for /");
const webAppBuild = await Bun.build({
  entrypoints: [path.join(siteDir, "src/web-app.ts")],
  outdir: distDir,
  ...bundleOptions,
});
if (!webAppBuild.success) {
  for (const log of webAppBuild.logs) console.error(log);
  process.exit(1);
}

const ssrWorkbenchHtml = `<div class="wb-main" style="width:100%">
  <header class="wb-topbar">
    <div class="tb-left"><a class="sb-brand" href="/"><img src="/favicon.svg" alt="Stoa" width="22" height="22" /><span>Stoa</span></a></div>
    <div class="tb-right"><a class="c-download-link" href="/download"><span>Desktop app</span></a></div>
  </header>
  <main class="wb-scroll is-welcome">
    <div class="welcome-wrap">
      <img class="welcome-mark" src="/favicon.svg" alt="Stoa" width="44" height="44" />
      <h1 class="welcome-h1">Stoa — <em>Local-First AI Workbench</em></h1>
      <p class="welcome-sub">${esc(en.heroSub)}</p>
      <div class="preview-cta-row"><a class="btn-ink-sm" href="/download">Native apps (${DEFAULT_TAG})</a><a class="btn-quiet-sm" href="/llms.txt">llms.txt</a></div>
    </div>
  </main>
</div>`;

// 3. Bundle Architectural Blueprint /download page
console.log("==> Building Architectural Blueprint /download page");
const dlBuild = await Bun.build({
  entrypoints: [path.join(siteDir, "src/main.ts")],
  outdir: downloadDistDir,
  ...bundleOptions,
});
if (!dlBuild.success) {
  for (const log of dlBuild.logs) console.error(log);
  process.exit(1);
}

function fileHash(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(data).digest("hex").slice(0, 8);
}

/**
 * Copies the fonts a stylesheet names to /fonts and points it at them, so a page loads only the
 * ones its text uses. Returns the URL of the font for Latin text, which every page needs.
 */
function publishFonts(cssPath: string, requireLatin = true): string {
  const fontDirs = ["@fontsource-variable/ysabeau", "@fontsource/newsreader"].map((pkg) =>
    path.join(siteDir, "node_modules", pkg, "files"),
  );
  fs.mkdirSync(path.join(distDir, "fonts"), { recursive: true });
  let latin = "";
  const css = fs.readFileSync(cssPath, "utf8").replace(/url\(\.\/files\/([\w-]+)\.(woff2?)\)/g, (_, name: string, ext: string) => {
    const source = fontDirs.map((dir) => path.join(dir, `${name}.${ext}`)).find((file) => fs.existsSync(file));
    if (!source) throw new Error(`Font file not found: ${name}.${ext}`);
    const url = `/fonts/${name}-${fileHash(source)}.${ext}`;
    fs.copyFileSync(source, path.join(distDir, url));
    if (name === "ysabeau-latin-wght-normal") latin = url;
    return `url(${url})`;
  });
  if ((requireLatin && !latin) || css.includes("data:font/") || css.includes("./files/")) {
    throw new Error(`Fonts are not separate files in ${cssPath}`);
  }
  fs.writeFileSync(cssPath, css);
  return latin;
}

const latinFont = publishFonts(path.join(distDir, "web-app.css"), true);
publishFonts(path.join(downloadDistDir, "main.css"), false);
const fontPreload = `<link rel="preload" as="font" type="font/woff2" href="${latinFont}" crossorigin />`;
const dlFontPreload = `<link rel="preload" as="font" type="font/woff2" href="/download/maple-mono.woff2" crossorigin />`;

// Emit crisp vector QR SVG pointing straight to the latest Android APK
const apkQr = generateQrMatrix(ANDROID_APK_URL);
const qrQuiet = 3;
const qrFull = apkQr.size + qrQuiet * 2;
const qrPaths: string[] = [];
for (let r = 0; r < apkQr.size; r++) {
  for (let c = 0; c < apkQr.size; c++) {
    if (apkQr.modules[r * apkQr.size + c]) {
      qrPaths.push(`M${c + qrQuiet},${r + qrQuiet}h1v1h-1z`);
    }
  }
}
fs.writeFileSync(
  path.join(downloadDistDir, "android-apk-qr.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${qrFull} ${qrFull}" shape-rendering="crispEdges"><rect width="${qrFull}" height="${qrFull}" fill="#ffffff"/><path d="${qrPaths.join("")}" fill="#0a0a0b"/></svg>`,
);

const staticAssets = [
  "logo.png",
  "favicon.png",
  "favicon.svg",
  "screenshot-light.png",
  "screenshot-dark.png",
  "maple-mono.woff2",
];
for (const asset of staticAssets) {
  fs.copyFileSync(path.join(publicDir, asset), path.join(downloadDistDir, asset));
}
// Also expose OG images & transparent favicons at site root
fs.copyFileSync(path.join(publicDir, "screenshot-dark.png"), path.join(distDir, "screenshot-dark.png"));
fs.copyFileSync(path.join(publicDir, "favicon.png"), path.join(distDir, "favicon.png"));
fs.copyFileSync(path.join(publicDir, "favicon.svg"), path.join(distDir, "favicon.svg"));
// Synchronous pre-paint theme & language initializer so reloads never flash light before dark.
// Authorized via exact SHA-256 hash in CSP (`dist/_headers`), avoiding `'unsafe-inline'`.
const THEME_BOOT_SCRIPT =
  '(()=>{try{var e=document.documentElement,t=localStorage.getItem("ran-theme"),d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme:dark)").matches);if(t==="dark"||t==="light"||t==="system"){var m=t==="system"?(d?"dark":"light"):t;e.setAttribute("data-ran-theme",m);e.setAttribute("theme",m)}var l=localStorage.getItem("stoa-lang");if(l==="zh"||l==="en")e.lang=l==="zh"?"zh-CN":"en"}catch(_){}})();';
const themeBootHash = crypto.createHash("sha256").update(THEME_BOOT_SCRIPT, "utf8").digest("base64");
const themeInitTag = `<script>${THEME_BOOT_SCRIPT}</script>`;

const headersFile = path.join(publicDir, "_headers");
if (fs.existsSync(headersFile)) {
  const rawHeaders = fs.readFileSync(headersFile, "utf8");
  const patchedHeaders = rawHeaders.replace(
    "script-src 'self';",
    `script-src 'self' 'sha256-${themeBootHash}';`,
  );
  if (!patchedHeaders.includes(`'sha256-${themeBootHash}'`)) {
    console.error("✗ Failed to inject theme boot script hash into dist/_headers CSP");
    process.exit(1);
  }
  fs.writeFileSync(path.join(distDir, "_headers"), patchedHeaders);
}

const webJsVer = fileHash(path.join(distDir, "web-app.js"));
const webCssVer = fileHash(path.join(distDir, "web-app.css"));
const favSvgVer = fileHash(path.join(distDir, "favicon.svg"));
const favPngVer = fileHash(path.join(distDir, "favicon.png"));
const dlJsVer = fileHash(path.join(downloadDistDir, "main.js"));
const dlCssVer = fileHash(path.join(downloadDistDir, "main.css"));

const wbTemplate = fs.readFileSync(path.join(publicDir, "workbench.html"), "utf8");
fs.writeFileSync(
  path.join(distDir, "index.html"),
  wbTemplate
    .replace("<!--__THEME_INIT__-->", themeInitTag)
    .replace("<!--__JSONLD__-->", workbenchJsonLdBlock)
    .replace("<!--__SSR_WORKBENCH__-->", ssrWorkbenchHtml)
    .replace("<!--__FONT_PRELOAD__-->", fontPreload)
    .replace('href="/web-app.css"', `href="/web-app.css?v=${webCssVer}"`)
    .replace('src="/web-app.js"', `src="/web-app.js?v=${webJsVer}"`)
    .replace('href="/favicon.svg"', `href="/favicon.svg?v=${favSvgVer}"`)
    .replace('href="/favicon.png"', `href="/favicon.png?v=${favPngVer}"`),
);

const ssrCardsHtml = ALL_PLATFORMS.map(
  (p) => `<div class="dl-card">
    <div><div class="dl-card-title">${esc(p.name)}</div><div class="dl-card-arch">${esc(p.arch)}</div><div class="dl-card-desc">${esc(en[p.descKey])}</div></div>
    <div class="dl-card-foot"><div class="dl-file-meta"><span>${esc(p.asset || p.format)}</span></div>${
      p.released
        ? `<a class="dl-btn" href="${RELEASES_BASE}/latest/download/${encodeURIComponent(p.asset)}">↓ ${esc(p.format)}</a>`
        : `<a class="dl-btn" href="${BUILD_GUIDE_URL}">${esc(en.buildFromSource)}</a>`
    }</div>
  </div>`,
).join("\n");

const ssrSpecsHtml = SPEC_ROWS.map(
  (r) => `<div class="arch-card"><div class="arch-kicker">${esc(en[r.kickerKey])}</div><div class="arch-title">${esc(en[r.labelKey])}</div><div class="arch-desc">${esc(en[r.valueKey])}</div></div>`,
).join("\n");

const ssrFaqHtml = FAQ_ITEMS.map(
  (f, i) => `<details class="faq-item"${i < 2 ? " open" : ""}><summary>${esc(en[f.qKey])}</summary><p class="faq-body">${esc(en[f.aKey])}</p></details>`,
).join("\n");

const ssrDownloadHtml = `<div class="page-shell"><header class="site-header"><div class="c-bar"><a class="c-brand" href="/"><img src="/favicon.svg" alt="Stoa" /><span>Stoa</span></a><div class="c-nav-wrap"><nav class="c-nav"><a href="#downloads">${esc(en.navDownloads)}</a><a href="/">Web App</a></nav></div></div></header><main class="canvas">
  <section class="hero">
    <a class="release-pill" href="${RELEASES_BASE}/tag/${DEFAULT_TAG}"><span class="live-dot"></span><span class="release-pill-ver">${DEFAULT_TAG}</span> · ${esc(en.eyebrow)}</a>
    <h1 class="hero-h1">${esc(en.heroTitlePre)}<em>${esc(en.heroTitleItalic)}</em></h1>
    <p class="hero-sub">${esc(en.heroSub)}</p>
    <div class="cta-row"><a class="btn-primary" href="${RELEASES_BASE}/tag/${DEFAULT_TAG}">Download Stoa ${DEFAULT_TAG}</a><a class="btn-secondary" href="${ANDROID_APK_URL}">Android APK</a><a class="btn-secondary" href="/">Open Web App →</a></div>
    <div class="hero-note">${esc(en.slimNote)}</div>
  </section>
  <section id="downloads" class="section">
    <div class="section-kicker">${esc(en.dlIndex)}</div>
    <h2 class="section-h2">${esc(en.dlTitle)}</h2>
    <div class="bento-desktop">${ssrCardsHtml}</div>
  </section>
  <section id="specs" class="section">
    <div class="section-kicker">${esc(en.specIndex)}</div>
    <h2 class="section-h2">${esc(en.specTitle)}</h2>
    <div class="arch-grid">${ssrSpecsHtml}</div>
  </section>
  <section id="faq" class="section">
    <div class="section-kicker">${esc(en.faqIndex)}</div>
    <h2 class="section-h2">${esc(en.faqTitle)}</h2>
    <div class="faq-grid">${ssrFaqHtml}</div>
  </section>
</main></div>`;

const dlTemplate = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
fs.writeFileSync(
  path.join(downloadDistDir, "index.html"),
  dlTemplate
    .replace("<!--__THEME_INIT__-->", themeInitTag)
    .replace("<!--__JSONLD__-->", jsonLdBlock)
    .replace("<!--__SSR_APP__-->", ssrDownloadHtml)
    .replace("<!--__FONT_PRELOAD__-->", dlFontPreload)
    .replace('href="/download/main.css"', `href="/download/main.css?v=${dlCssVer}"`)
    .replace('src="/download/main.js"', `src="/download/main.js?v=${dlJsVer}"`)
    .replace('href="/favicon.svg"', `href="/favicon.svg?v=${favSvgVer}"`)
    .replace('href="/favicon.png"', `href="/favicon.png?v=${favPngVer}"`),
);

// 4. Emit Agent-friendly /llms.txt & /releases.json at root
const llmsTxt = `# Stoa

> Local-first native AI engineering workbench (~14 MB, non-Electron) for macOS, Windows, Linux, Android, and iOS, plus a browser BYOK workbench. The native apps unify local llama.cpp / Apple MLX inference, signed-in official CLIs (Claude Code / Codex / Antigravity), multi-provider Cloud APIs, sandboxed parallel Git working copies, and E2EE 5G Mobile Companion + lock-screen remote desktop.

- Web App (BYOK Cloud API, chat only; does not control Stoa Desktop): ${SITE_ORIGIN}/
- Apps Page: ${SITE_ORIGIN}/download
${DOWNLOADS_PUBLIC ? `- Repository: ${REPO_URL}\n` : ""}- License: MIT
- Current Version: ${DEFAULT_TAG}
- Machine-readable Release Manifest: ${SITE_ORIGIN}/releases.json

## Downloads

${
  DOWNLOADS_PUBLIC
    ? `${RELEASED_PLATFORMS.map(
        (p) => `- **${p.name}** (${p.arch}, ${p.format}): ${RELEASES_BASE}/latest/download/${p.asset} — ${en[p.descKey]}`,
      ).join("\n")}\n\nBuild the app for any other platform from source: ${BUILD_GUIDE_URL}`
    : `${en.dlNotPublic}\n\n${ALL_PLATFORMS.map((p) => `- **${p.name}** (${p.arch}): ${en[p.descKey]}`).join("\n")}`
}

## Technical Architecture

${SPEC_ROWS.map((r) => `- **${en[r.labelKey]}**: ${en[r.valueKey]}`).join("\n")}

## Frequently Asked Questions

${FAQ_ITEMS.map((f) => `### ${en[f.qKey]}\n${en[f.aKey]}`).join("\n\n")}
`;
fs.writeFileSync(path.join(distDir, "llms.txt"), llmsTxt);

const releasesJson = {
  name: "Stoa",
  version: DEFAULT_VERSION,
  tag: DEFAULT_TAG,
  date: today,
  license: "MIT",
  webAppUrl: `${SITE_ORIGIN}/`,
  downloadPageUrl: `${SITE_ORIGIN}/download`,
  llmsTxt: `${SITE_ORIGIN}/llms.txt`,
  downloadsPublic: DOWNLOADS_PUBLIC,
  ...(DOWNLOADS_PUBLIC ? { repository: REPO_URL, releaseUrl: `${RELEASES_BASE}/tag/${DEFAULT_TAG}` } : {}),
  platforms: (DOWNLOADS_PUBLIC ? RELEASED_PLATFORMS : []).map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    arch: p.arch,
    format: p.format,
    filename: p.asset,
    downloadUrl: `${RELEASES_BASE}/latest/download/${p.asset}`,
    description: en[p.descKey],
  })),
};
fs.writeFileSync(path.join(distDir, "releases.json"), JSON.stringify(releasesJson, null, 2));

// 5. Emit robots.txt & sitemap.xml
fs.writeFileSync(
  path.join(distDir, "robots.txt"),
  `User-agent: *\nAllow: /\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n# LLM-friendly summary: ${SITE_ORIGIN}/llms.txt\n# Release manifest: ${SITE_ORIGIN}/releases.json\n`,
);
fs.writeFileSync(
  path.join(distDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_ORIGIN}/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${SITE_ORIGIN}/download</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.95</priority>
  </url>
  <url>
    <loc>${SITE_ORIGIN}/llms.txt</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
</urlset>
`,
);

// 6. Post-build verification & asset size guard
const requiredRoot = [
  "index.html",
  "web-app.js",
  "web-app.css",
  "llms.txt",
  "releases.json",
  "robots.txt",
  "sitemap.xml",
  "screenshot-dark.png",
  "favicon.png",
  "favicon.svg",
];
const requiredDownload = ["index.html", "main.js", "main.css", "android-apk-qr.svg", ...staticAssets];
for (const file of requiredRoot) {
  const full = path.join(distDir, file);
  const st = fs.existsSync(full) ? fs.statSync(full) : null;
  if (!st || st.size === 0) {
    console.error(`✗ Missing root dist artifact: ${file}`);
    process.exit(1);
  }
  if ((file === "web-app.js" || file === "web-app.css") && st.size > 1024 * 1024) {
    console.error(`✗ /${file} too large (${(st.size / (1024 * 1024)).toFixed(1)} MB > 1 MB)`);
    process.exit(1);
  }
}
for (const file of requiredDownload) {
  const full = path.join(downloadDistDir, file);
  const st = fs.existsSync(full) ? fs.statSync(full) : null;
  if (!st || st.size === 0) {
    console.error(`✗ Missing /download dist artifact: ${file}`);
    process.exit(1);
  }
  if ((file === "main.css" || file === "main.js") && st.size > 1024 * 1024) {
    console.error(`✗ /download/${file} too large (${(st.size / (1024 * 1024)).toFixed(1)} MB > 1 MB)`);
    process.exit(1);
  }
}
const rootHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
for (const ref of ["/web-app.js", "/web-app.css", 'href="/download"', "SoftwareApplication", themeInitTag, 'name="color-scheme"']) {
  if (!rootHtml.includes(ref)) {
    console.error(`✗ /index.html missing expected marker: ${ref}`);
    process.exit(1);
  }
}
if (rootHtml.includes('"FAQPage"')) {
  console.error("✗ /index.html should not emit FAQPage JSON-LD (kept on /download)");
  process.exit(1);
}
const dlHtml = fs.readFileSync(path.join(downloadDistDir, "index.html"), "utf8");
for (const ref of [
  "/download/main.js",
  "/download/main.css",
  "SoftwareApplication",
  "FAQPage",
  themeInitTag,
  'name="color-scheme"',
  DOWNLOADS_PUBLIC ? "/latest/download/Stoa-macos.dmg" : en.notPublicShort,
  DOWNLOADS_PUBLIC ? "/latest/download/Stoa-android.apk" : en.notPublicShort,
]) {
  if (!dlHtml.includes(ref)) {
    console.error(`✗ /download/index.html missing expected marker: ${ref}`);
    process.exit(1);
  }
}
JSON.parse(fs.readFileSync(path.join(distDir, "releases.json"), "utf8"));
const webJsKb = (fs.statSync(path.join(distDir, "web-app.js")).size / 1024).toFixed(1);
const webCssKb = (fs.statSync(path.join(distDir, "web-app.css")).size / 1024).toFixed(1);
console.log(`✓ Built & verified stoa.chaxus.com (/ = Web-Native Workbench ${webJsKb} KB JS + ${webCssKb} KB CSS, /download = Monochrome Editorial)`);
