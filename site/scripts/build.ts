#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import {
  ALL_PLATFORMS,
  BREW_CMD,
  DEFAULT_TAG,
  DEFAULT_VERSION,
  FAQ_ITEMS,
  I18N,
  RELEASES_BASE,
  REPO_URL,
  SITE_ORIGIN,
  SPEC_ROWS,
} from "../src/content";

const siteDir = path.resolve(import.meta.dir, "..");
const repoRoot = path.resolve(siteDir, "..");
const distDir = path.join(siteDir, "dist");
const downloadDistDir = path.join(distDir, "download");
const publicDir = path.join(siteDir, "public");
const webPkgTmpDir = path.join(repoRoot, ".nsh/out/web-site");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(downloadDistDir, { recursive: true });

// 1. Package Stoa nsh Web Workbench into root `/` (site/dist/)
console.log("==> Packaging Stoa nsh Web Workbench for /");
fs.rmSync(webPkgTmpDir, { recursive: true, force: true });
const nshBin = fs.existsSync(`${process.env.HOME ?? ""}/.local/bin/nsh`)
  ? `${process.env.HOME}/.local/bin/nsh`
  : "nsh";
const pkgProc = Bun.spawnSync([nshBin, "package", "--target", "web", "-o", webPkgTmpDir], {
  cwd: repoRoot,
  stdout: "inherit",
  stderr: "inherit",
});
if (pkgProc.exitCode !== 0) {
  console.error("✗ nsh package --target web failed");
  process.exit(1);
}
const nshWebOut = path.join(webPkgTmpDir, "Stoa");
fs.cpSync(nshWebOut, distDir, { recursive: true });

// 2. Build structured JSON-LD (SoftwareApplication + FAQPage) for SEO & GEO
const en = I18N.en;
const zh = I18N.zh;
const today = new Date().toISOString().slice(0, 10);

const softwareJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Stoa",
  alternateName: "Stoa Local-First AI Workbench",
  url: `${SITE_ORIGIN}/`,
  downloadUrl: `${SITE_ORIGIN}/download`,
  softwareVersion: DEFAULT_VERSION,
  datePublished: today,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux, Android, iOS, Web",
  license: "https://opensource.org/licenses/MIT",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  codeRepository: REPO_URL,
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

const jsonLdBlock = [
  `<script type="application/ld+json">${JSON.stringify(softwareJsonLd)}</script>`,
  `<script type="application/ld+json">${JSON.stringify(faqJsonLd)}</script>`,
].join("\n  ");

// 3. Inject SEO/GEO/Agent metadata into root `/` nsh Web index.html
const rootIndexPath = path.join(distDir, "index.html");
let rootHtml = fs.readFileSync(rootIndexPath, "utf8");
const rootHeadInject = [
  `<meta name="description" content="Stoa Web — Local-first AI workbench in your browser (BYOK Cloud API & 5G Relay). Download native macOS, Windows, Linux, Android & iOS apps at /download." />`,
  `<link rel="canonical" href="${SITE_ORIGIN}/" />`,
  `<link rel="alternate" type="text/markdown" href="/llms.txt" title="LLM-friendly summary (llms.txt)" />`,
  `<link rel="alternate" type="application/json" href="/releases.json" title="Machine-readable release manifest" />`,
  `<meta property="og:type" content="website" />`,
  `<meta property="og:title" content="Stoa — Local-First Native AI Workbench" />`,
  `<meta property="og:description" content="Use Stoa in your browser with your own API key, or download native macOS, Windows, Linux, Android & iOS apps." />`,
  `<meta property="og:image" content="${SITE_ORIGIN}/screenshot-dark.png" />`,
  `<meta name="twitter:card" content="summary_large_image" />`,
  jsonLdBlock,
].join("\n  ");
rootHtml = rootHtml.replace("</head>", `  ${rootHeadInject}\n</head>`);
// Provide zero-JS crawler / agent noscript links inside root Web app
const rootNoscript = `<noscript><main style="max-width:740px;margin:48px auto;padding:0 24px;font-family:sans-serif"><h1>Stoa — Local-First Native AI Workbench (${DEFAULT_TAG})</h1><p>${en.heroSub}</p><p><a href="/download">Download native apps for macOS, Windows, Linux, Android &amp; iOS</a> · <a href="/llms.txt">llms.txt</a> · <a href="/releases.json">releases.json</a></p></main></noscript>`;
rootHtml = rootHtml.replace("</body>", `${rootNoscript}\n</body>`);
fs.writeFileSync(rootIndexPath, rootHtml);

// 4. Bundle Monochrome Editorial Download Page into `/download/`
console.log("==> Building Monochrome Editorial /download page");
const dlBuild = await Bun.build({
  entrypoints: [path.join(siteDir, "src/main.ts")],
  outdir: downloadDistDir,
  target: "browser",
  minify: true,
});
if (!dlBuild.success) {
  for (const log of dlBuild.logs) console.error(log);
  process.exit(1);
}

const staticAssets = [
  "logo.png",
  "favicon.png",
  "screenshot-light.png",
  "screenshot-dark.png",
  "maple-mono.woff2",
];
for (const asset of staticAssets) {
  fs.copyFileSync(path.join(publicDir, asset), path.join(downloadDistDir, asset));
}
// Also expose OG images at site root
fs.copyFileSync(path.join(publicDir, "screenshot-dark.png"), path.join(distDir, "screenshot-dark.png"));
fs.copyFileSync(path.join(publicDir, "favicon.png"), path.join(distDir, "favicon.png"));

function esc(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const ssrRowsHtml = ALL_PLATFORMS.map(
  (p) => `<div class="folio-row">
    <div class="folio-left"><div><div class="folio-name">${esc(p.name)}</div><div class="folio-arch">${esc(p.arch)}</div></div></div>
    <div><div class="folio-desc">${esc(zh[p.descKey])}</div><div class="folio-file">${esc(p.asset)}</div></div>
    <a class="folio-action" href="${RELEASES_BASE}/latest/download/${encodeURIComponent(p.asset)}">↓ ${esc(p.format)}</a>
  </div>`,
).join("\n");

const ssrSpecsHtml = SPEC_ROWS.map(
  (r) => `<div class="spec-row"><dt class="spec-dt">${esc(zh[r.labelKey])}</dt><dd class="spec-dd">${esc(zh[r.valueKey])}</dd></div>`,
).join("\n");

const ssrFaqHtml = FAQ_ITEMS.map(
  (f, i) => `<details class="faq-item"${i === 0 ? " open" : ""}><summary>${esc(zh[f.qKey])}</summary><p class="faq-body">${esc(zh[f.aKey])}</p></details>`,
).join("\n");

const ssrDownloadHtml = `<main class="spine">
  <section class="hero">
    <div class="kicker">${DEFAULT_TAG} · ${esc(zh.eyebrow)}</div>
    <h1 class="hero-h1">${esc(zh.heroTitlePre)}<em>${esc(zh.heroTitleItalic)}</em></h1>
    <p class="hero-sub">${esc(zh.heroSub)}</p>
    <div class="cta-row"><a class="btn-ink" href="${RELEASES_BASE}/tag/${DEFAULT_TAG}">Download Stoa ${DEFAULT_TAG}</a><a class="btn-quiet" href="/">Open Web App →</a></div>
    <div class="brew-line"><span>$</span><code>${esc(BREW_CMD)}</code></div>
    <div class="hero-note">${esc(zh.slimNote)}</div>
  </section>
  <section id="downloads" class="section">
    <div class="section-kicker">${esc(zh.dlIndex)}</div>
    <h2 class="section-h2">${esc(zh.dlTitle)}</h2>
    <div class="folio-list">${ssrRowsHtml}</div>
  </section>
  <section id="specs" class="section">
    <div class="section-kicker">${esc(zh.specIndex)}</div>
    <h2 class="section-h2">${esc(zh.specTitle)}</h2>
    <dl class="spec-grid">${ssrSpecsHtml}</dl>
    <div class="faq-list">${ssrFaqHtml}</div>
  </section>
</main>`;

const dlTemplate = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
fs.writeFileSync(
  path.join(downloadDistDir, "index.html"),
  dlTemplate.replace("<!--__JSONLD__-->", jsonLdBlock).replace("<!--__SSR_APP__-->", ssrDownloadHtml),
);

// 5. Emit Agent-friendly /llms.txt & /releases.json at root
const llmsTxt = `# Stoa

> Local-first native AI workbench (~14 MB, non-Electron) for macOS, Windows, Linux, Android, iOS, and Web. Unifies local llama.cpp / Apple MLX inference, multi-provider Cloud APIs, official CLIs (Claude Code / Codex / Gemini), and 5G Mobile Companion remote control.

- Web App (BYOK Cloud API & 5G Relay): ${SITE_ORIGIN}/
- Downloads Page: ${SITE_ORIGIN}/download
- Repository: ${REPO_URL}
- License: MIT
- Latest Version: ${DEFAULT_TAG} (${today})
- Machine-readable Release Manifest: ${SITE_ORIGIN}/releases.json

## Quick Install

- macOS (Homebrew Cask): \`${BREW_CMD}\`

## Direct Downloads (${DEFAULT_TAG})

${ALL_PLATFORMS.map(
  (p) => `- **${p.name}** (${p.arch}, ${p.format}): ${RELEASES_BASE}/latest/download/${p.asset} — ${en[p.descKey]}`,
).join("\n")}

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
  repository: REPO_URL,
  releaseUrl: `${RELEASES_BASE}/tag/${DEFAULT_TAG}`,
  llmsTxt: `${SITE_ORIGIN}/llms.txt`,
  homebrew: BREW_CMD,
  platforms: ALL_PLATFORMS.map((p) => ({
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

// 6. Emit robots.txt & sitemap.xml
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

// 7. Post-build verification
const requiredRoot = ["index.html", "llms.txt", "releases.json", "robots.txt", "sitemap.xml", "screenshot-dark.png"];
const requiredDownload = ["index.html", "main.js", "main.css", ...staticAssets];
for (const file of requiredRoot) {
  const full = path.join(distDir, file);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
    console.error(`✗ Missing root dist artifact: ${file}`);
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
const dlHtml = fs.readFileSync(path.join(downloadDistDir, "index.html"), "utf8");
for (const ref of ["/download/main.js", "/download/main.css", "SoftwareApplication", "FAQPage", "Stoa-macos.dmg"]) {
  if (!dlHtml.includes(ref)) {
    console.error(`✗ /download/index.html missing expected marker: ${ref}`);
    process.exit(1);
  }
}
JSON.parse(fs.readFileSync(path.join(distDir, "releases.json"), "utf8"));
console.log(`✓ Built & verified stoa.chaxus.com (/ = nsh Web Workbench, /download = Monochrome Editorial, llms.txt + releases.json)`);
