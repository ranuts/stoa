#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";

const siteDir = path.resolve(import.meta.dir, "..");
const distDir = path.join(siteDir, "dist");
const publicDir = path.join(siteDir, "public");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle TypeScript + ranui + @alixex/ranview + ranuts for browser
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
for (const asset of ["logo.png", "favicon.png"]) {
  fs.copyFileSync(path.join(publicDir, asset), path.join(distDir, asset));
}

// 3. Emit index.html with OpenGraph + instant-paint SSR fallback (hydrated by ranview)
const template = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const ssrFallback = `<div class="stoa-container" style="padding:72px 24px;text-align:center">
    <h1 class="stoa-h1">Stoa — 本地优先的原生 AI 工作台</h1>
    <p class="stoa-subtitle">一套代码原生覆盖 macOS、Windows、Linux、Android 与 iOS。</p>
    <p><a href="https://github.com/chaxus/stoa/releases/latest">Download latest release on GitHub →</a></p>
  </div>`;
const finalHtml = template.replace('<div id="app"></div>', `<div id="app">${ssrFallback}</div>`);
fs.writeFileSync(path.join(distDir, "index.html"), finalHtml);

// 4. Emit SEO metadata (robots.txt & sitemap.xml)
fs.writeFileSync(
  path.join(distDir, "robots.txt"),
  `User-agent: *\nAllow: /\nSitemap: https://stoa.chaxus.com/sitemap.xml\n`,
);
const today = new Date().toISOString().slice(0, 10);
fs.writeFileSync(
  path.join(distDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://stoa.chaxus.com/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`,
);

// 5. Post-build dist verification (atlas/ranpress verify pattern)
const required = [
  "index.html",
  "main.js",
  "main.css",
  "logo.png",
  "favicon.png",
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
for (const ref of ["./main.js", "./main.css", "./favicon.png"]) {
  if (!htmlOut.includes(ref)) {
    console.error(`✗ index.html missing expected asset reference: ${ref}`);
    process.exit(1);
  }
}
console.log(`✓ Built & verified stoa.chaxus.com (${required.length} dist artifacts)`);
