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
const distDir = path.join(siteDir, "dist");
const publicDir = path.join(siteDir, "public");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle TypeScript + ranui + @alixex/ranview + ranuts + Newsreader font for browser
const buildRes = await Bun.build({
  entrypoints: [path.join(siteDir, "src/main.ts")],
  outdir: distDir,
  target: "browser",
  minify: true,
});
if (!buildRes.success) {
  for (const log of buildRes.logs) console.error(log);
  process.exit(1);
}

// 2. Copy static assets
const staticAssets = [
  "logo.png",
  "favicon.png",
  "screenshot-light.png",
  "screenshot-dark.png",
  "maple-mono.woff2",
];
for (const asset of staticAssets) {
  fs.copyFileSync(path.join(publicDir, asset), path.join(distDir, asset));
}

// 3. Build structured JSON-LD (SoftwareApplication + FAQPage) for SEO & GEO
const en = I18N.en;
const zh = I18N.zh;
const today = new Date().toISOString().slice(0, 10);

const softwareJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Stoa",
  alternateName: "Stoa Local-First AI Workbench",
  url: `${SITE_ORIGIN}/`,
  downloadUrl: `${RELEASES_BASE}/tag/${DEFAULT_TAG}`,
  softwareVersion: DEFAULT_VERSION,
  datePublished: today,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux, Android, iOS",
  license: "https://opensource.org/licenses/MIT",
  isAccessibleForFree: true,
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
  },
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
    acceptedAnswer: {
      "@type": "Answer",
      text: en[item.aKey],
    },
  })),
};

const jsonLdBlock = [
  `<script type="application/ld+json">${JSON.stringify(softwareJsonLd)}</script>`,
  `<script type="application/ld+json">${JSON.stringify(faqJsonLd)}</script>`,
].join("\n  ");

// 4. Emit full semantic zero-JS SSR HTML inside #app for crawlers, LLMs & instant first paint
function esc(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const ssrRowsHtml = ALL_PLATFORMS.map(
  (p) => `<div class="stoa-row">
    <div class="stoa-row-os">
      <div><div class="stoa-os-name">${esc(p.name)}</div><div class="stoa-os-arch">${esc(p.arch)} · ${esc(p.format)}</div></div>
    </div>
    <div><div class="stoa-row-desc">${esc(zh[p.descKey])}</div><div class="stoa-row-file">${esc(p.asset)}</div></div>
    <a class="stoa-row-cta" href="${RELEASES_BASE}/latest/download/${encodeURIComponent(p.asset)}">${esc(zh[p.btnKey])}</a>
  </div>`,
).join("\n");

const ssrSpecsHtml = SPEC_ROWS.map(
  (r) => `<div class="stoa-spec-item"><dt class="stoa-spec-dt">${esc(zh[r.labelKey])}</dt><dd class="stoa-spec-dd">${esc(zh[r.valueKey])}</dd></div>`,
).join("\n");

const ssrFaqHtml = FAQ_ITEMS.map(
  (f, i) => `<details class="stoa-faq-item"${i === 0 ? " open" : ""}><summary>${esc(zh[f.qKey])}</summary><p class="stoa-faq-body">${esc(zh[f.aKey])}</p></details>`,
).join("\n");

const ssrAppHtml = `<div class="stoa-shell"><div class="stoa-frame"><main class="stoa-inner">
  <section class="stoa-hero">
    <div class="stoa-eyebrow">${esc(zh.eyebrow)} · ${DEFAULT_TAG}</div>
    <h1 class="stoa-h1">${esc(zh.heroTitlePre)}<span class="stoa-h1-serif">${esc(zh.heroTitleItalic)}</span></h1>
    <p class="stoa-sub">${esc(zh.heroSub)}</p>
    <div class="stoa-actions">
      <a class="stoa-btn-cta" href="${RELEASES_BASE}/tag/${DEFAULT_TAG}">Download Stoa ${DEFAULT_TAG}</a>
      <div class="stoa-brew"><span class="stoa-brew-prefix">$</span><code>${esc(BREW_CMD)}</code></div>
    </div>
    <div class="stoa-meta-line">${esc(zh.slimNote)}</div>
    <div class="stoa-stage"><img class="stoa-stage-img" src="./screenshot-dark.png" alt="Stoa Local-First Native AI Workbench" /></div>
  </section>
  <section id="downloads" class="stoa-band">
    <div class="stoa-index">${esc(zh.dlIndex)}</div>
    <h2 class="stoa-h2">${esc(zh.dlTitle)}</h2>
    <p class="stoa-band-desc">${esc(zh.dlDesc)}</p>
    <div class="stoa-matrix">${ssrRowsHtml}</div>
  </section>
  <section id="specs" class="stoa-band">
    <div class="stoa-index">${esc(zh.specIndex)}</div>
    <h2 class="stoa-h2">${esc(zh.specTitle)}</h2>
    <div class="stoa-two-col">
      <dl class="stoa-spec-list">${ssrSpecsHtml}</dl>
      <div class="stoa-faq-list">${ssrFaqHtml}</div>
    </div>
    <div class="stoa-agent-strip">
      <span>${esc(zh.agentBarLabel)}</span>
      <div class="stoa-agent-links">
        <a class="stoa-agent-pill" href="/llms.txt">/llms.txt</a>
        <a class="stoa-agent-pill" href="/releases.json">/releases.json</a>
        <a class="stoa-agent-pill" href="/sitemap.xml">/sitemap.xml</a>
      </div>
    </div>
  </section>
</main></div></div>`;

const template = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const finalHtml = template
  .replace("<!--__JSONLD__-->", jsonLdBlock)
  .replace("<!--__SSR_APP__-->", ssrAppHtml);
fs.writeFileSync(path.join(distDir, "index.html"), finalHtml);

// 5. Emit Agent-friendly /llms.txt (llmstxt.org standard)
const llmsTxt = `# Stoa

> Local-first native AI workbench (~14 MB, non-Electron) for macOS, Windows, Linux, Android, and iOS. Unifies local llama.cpp / Apple MLX inference, multi-provider Cloud APIs, official CLIs (Claude Code / Codex / Gemini), and 5G Mobile Companion remote control.

- Homepage: ${SITE_ORIGIN}/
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

// 6. Emit Machine-readable /releases.json
const releasesJson = {
  name: "Stoa",
  version: DEFAULT_VERSION,
  tag: DEFAULT_TAG,
  date: today,
  license: "MIT",
  homepage: `${SITE_ORIGIN}/`,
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

// 7. Emit robots.txt & sitemap.xml (SEO + GEO + AI crawler friendly)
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
    <loc>${SITE_ORIGIN}/llms.txt</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
</urlset>
`,
);

// 8. Post-build verification (atlas/ranpress verify pattern)
const required = [
  "index.html",
  "main.js",
  "main.css",
  ...staticAssets,
  "llms.txt",
  "releases.json",
  "robots.txt",
  "sitemap.xml",
];
for (const file of required) {
  const full = path.join(distDir, file);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
    console.error(`✗ Missing or empty dist artifact: ${file}`);
    process.exit(1);
  }
}
const htmlOut = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
for (const ref of ["./main.js", "./main.css", "./favicon.png", "application/ld+json", "FAQPage", "SoftwareApplication", "/llms.txt", "/releases.json"]) {
  if (!htmlOut.includes(ref)) {
    console.error(`✗ index.html missing expected marker: ${ref}`);
    process.exit(1);
  }
}
JSON.parse(fs.readFileSync(path.join(distDir, "releases.json"), "utf8"));
console.log(`✓ Built & verified stoa.chaxus.com (${required.length} dist artifacts, SSR + JSON-LD + llms.txt + releases.json)`);
