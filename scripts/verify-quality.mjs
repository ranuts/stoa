#!/usr/bin/env node
/**
 * Lightweight mechanical quality gate for Stoa (inspired by DeepSeek Harness verify-* scripts).
 * Checks:
 *  1. Locale key parity between locales/en.json and locales/zh-CN.json
 *  2. Version parity between nsh.json and package.json
 *  3. Zero legacy ./vendor/ranlexer imports
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
let failures = 0;

function fail(msg) {
  console.error(`✗ ${msg}`);
  failures++;
}

function pass(msg) {
  console.log(`✓ ${msg}`);
}

// 1. Locale key parity
function flattenKeys(obj, prefix = "") {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flattenKeys(v, full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const en = JSON.parse(fs.readFileSync(path.join(root, "locales/en.json"), "utf8"));
const zh = JSON.parse(fs.readFileSync(path.join(root, "locales/zh-CN.json"), "utf8"));
const enKeys = new Set(flattenKeys(en));
const zhKeys = new Set(flattenKeys(zh));
const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k));
const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k));
if (missingInZh.length > 0 || missingInEn.length > 0) {
  fail(`Locale key drift: missing in zh-CN=[${missingInZh.join(", ")}], missing in en=[${missingInEn.join(", ")}]`);
} else {
  pass(`Locale key parity (${enKeys.size} keys matched across en.json & zh-CN.json)`);
}

// 2. Version parity
const nshJson = JSON.parse(fs.readFileSync(path.join(root, "nsh.json"), "utf8"));
const pkgJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (nshJson.version !== pkgJson.version) {
  fail(`Version mismatch: nsh.json=${nshJson.version} vs package.json=${pkgJson.version}`);
} else {
  pass(`Version parity (${nshJson.version}, build ${nshJson.build})`);
}

// 3. No legacy vendor/ranlexer imports
function scanTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) scanTsFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const srcFiles = [path.join(root, "App.tsx"), ...scanTsFiles(path.join(root, "src"))];
const vendorHits = [];
for (const file of srcFiles) {
  const txt = fs.readFileSync(file, "utf8");
  if (txt.includes("./vendor/ranlexer")) {
    vendorHits.push(path.relative(root, file));
  }
}
if (vendorHits.length > 0) {
  fail(`Legacy ./vendor/ranlexer import found in: ${vendorHits.join(", ")}`);
} else {
  pass(`Zero legacy ./vendor/ranlexer imports (${srcFiles.length} TS/TSX files checked)`);
}

// 4. Validate bundled skills/*/SKILL.md frontmatter
const skillsDir = path.join(root, "skills");
if (fs.existsSync(skillsDir)) {
  const skillFolders = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."));
  let validSkills = 0;
  for (const folder of skillFolders) {
    const mdPath = path.join(skillsDir, folder.name, "SKILL.md");
    if (!fs.existsSync(mdPath)) {
      fail(`Missing SKILL.md in skills/${folder.name}`);
      continue;
    }
    const content = fs.readFileSync(mdPath, "utf8").trim();
    if (!content.startsWith("---") || !content.includes("name:")) {
      fail(`Invalid SKILL.md frontmatter in skills/${folder.name}/SKILL.md`);
      continue;
    }
    validSkills++;
  }
  if (validSkills > 0) {
    pass(`Validated ${validSkills} bundled skills/*/SKILL.md files`);
  }
}

// 5. Changelog directory <-> changelogs/README.md bidirectional parity
const changelogsDir = path.join(root, "changelogs");
const changelogIndexPath = path.join(changelogsDir, "README.md");
if (fs.existsSync(changelogsDir) && fs.existsSync(changelogIndexPath)) {
  const indexText = fs.readFileSync(changelogIndexPath, "utf8");
  const actualFiles = new Set(
    fs
      .readdirSync(changelogsDir)
      .filter((name) => name.endsWith(".md") && name !== "README.md"),
  );
  const linkedFiles = new Set();
  for (const match of indexText.matchAll(/\]\(([0-9]{4}-[0-9]{2}-[0-9]{2}-[^)\s]+\.md)\)/g)) {
    linkedFiles.add(match[1]);
  }
  const unindexed = [...actualFiles].filter((f) => !linkedFiles.has(f));
  const brokenLinks = [...linkedFiles].filter((f) => !actualFiles.has(f));
  if (unindexed.length > 0 || brokenLinks.length > 0) {
    fail(
      `Changelog index drift: unindexed=[${unindexed.join(", ")}], broken=[${brokenLinks.join(", ")}]`,
    );
  } else {
    pass(`Changelog index parity (${actualFiles.size} entries matched in changelogs/README.md)`);
  }
}

// 6. Zero TypeScript type escapes (@ts-ignore, @ts-expect-error, as any)
const escapeHits = [];
const escapeRe = /@ts-ignore|@ts-expect-error|\bas any\b/;
for (const file of srcFiles) {
  const txt = fs.readFileSync(file, "utf8");
  if (escapeRe.test(txt)) {
    escapeHits.push(path.relative(root, file));
  }
}
if (escapeHits.length > 0) {
  fail(`TypeScript type escape found in: ${escapeHits.join(", ")}`);
} else {
  pass(`Zero TypeScript type escapes (${srcFiles.length} TS/TSX files checked)`);
}

if (failures > 0) {
  process.exit(1);
}
