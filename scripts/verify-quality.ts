#!/usr/bin/env bun
// Lightweight mechanical quality gate for Stoa (runs natively on Bun + TypeScript).
// Checks:
//  1. Locale key parity between locales/en.json and locales/zh-CN.json
//  2. Version parity between nsh.json and package.json
//  3. Zero legacy ./vendor/ranlexer imports
//  4. Valid frontmatter in bundled skills/*/SKILL.md
//  5. Bidirectional parity between changelogs/*.md and changelogs/README.md
//  6. Zero TypeScript type escapes (@ts-ignore, @ts-expect-error, as any)
//  7. Zero stray .js / .mjs / .cjs files in repository source & scripts
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
let failures = 0;

function fail(msg: string): void {
  console.error(`✗ ${msg}`);
  failures++;
}

function pass(msg: string): void {
  console.log(`✓ ${msg}`);
}

// 1. Locale key parity
function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flattenKeys(v as Record<string, unknown>, full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const en = JSON.parse(fs.readFileSync(path.join(root, "locales/en.json"), "utf8")) as Record<string, unknown>;
const zh = JSON.parse(fs.readFileSync(path.join(root, "locales/zh-CN.json"), "utf8")) as Record<string, unknown>;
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
const nshJson = JSON.parse(fs.readFileSync(path.join(root, "nsh.json"), "utf8")) as {
  version: string;
  build?: number;
};
const pkgJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
  version: string;
};
if (nshJson.version !== pkgJson.version) {
  fail(`Version mismatch: nsh.json=${nshJson.version} vs package.json=${pkgJson.version}`);
} else {
  pass(`Version parity (${nshJson.version}, build ${nshJson.build ?? 0})`);
}

// 3. No legacy vendor/ranlexer imports
function scanFiles(dir: string, matcher: (name: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name.startsWith(".") ||
      entry.name === "node_modules" ||
      entry.name === "dist"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) scanFiles(full, matcher, out);
    else if (matcher(entry.name)) out.push(full);
  }
  return out;
}

const srcFiles = [
  path.join(root, "App.tsx"),
  ...scanFiles(path.join(root, "src"), (name) => /\.(ts|tsx)$/.test(name)),
];
const vendorHits: string[] = [];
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
  const linkedFiles = new Set<string>();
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
const escapeHits: string[] = [];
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

// 7. Zero legacy JavaScript (.js / .mjs / .cjs) files in project source & scripts
const strayJsFiles = scanFiles(root, (name) => /\.(js|mjs|cjs)$/.test(name)).map((f) =>
  path.relative(root, f),
);
if (strayJsFiles.length > 0) {
  fail(`Stray JS file(s) found (use Bun + TypeScript instead): ${strayJsFiles.join(", ")}`);
} else {
  pass("Zero legacy .js/.mjs/.cjs files (100% TypeScript + Bun)");
}

// 8. Zero Tailwind CSS arbitrary-value JIT syntax ([...]) — enforce standard Tailwind design tokens
const jitTokenRe =
  /(?<![A-Za-z0-9_-])(?:[a-z0-9-]+:)*(?:!)?(?:-)?(?:text|w|h|min-w|max-w|min-h|max-h|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|rounded|rounded-t|rounded-b|rounded-l|rounded-r|top|bottom|left|right|inset|bg|border|leading|tracking|scale|translate-x|translate-y|z|space-x|space-y|size|basis|shadow|ring|outline|opacity)(?:-[a-z0-9-]+)*-(?:\[[^\]]+\]|(?:[a-z0-9-]+\/\[[^\]]+\]))/g;
const jitHits: string[] = [];
for (const file of srcFiles.filter((f) => f.endsWith(".tsx"))) {
  const txt = fs.readFileSync(file, "utf8");
  for (const line of txt.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    const matches = line.match(jitTokenRe);
    if (matches && matches.length > 0) {
      jitHits.push(`${path.relative(root, file)} (${matches[0]})`);
      break;
    }
  }
}
if (jitHits.length > 0) {
  fail(`Tailwind arbitrary JIT syntax found (use standard Tailwind tokens instead): ${jitHits.join(", ")}`);
} else {
  pass(`Zero Tailwind arbitrary JIT tokens (${srcFiles.filter((f) => f.endsWith(".tsx")).length} TSX files checked)`);
}

// 9. The Homebrew Cask names a published release: its sha256 exists only once that release
//    does, so it may trail the app's version but never lead it
const caskPath = path.join(root, "packaging/homebrew/stoa.rb");
if (fs.existsSync(caskPath)) {
  const caskMatch = fs.readFileSync(caskPath, "utf8").match(/^\s*version\s+"([^"]+)"/m);
  const caskVer = caskMatch?.[1] ?? "";
  if (!caskVer || Bun.semver.order(caskVer, nshJson.version) > 0) {
    fail(`Homebrew Cask is ahead of the app: stoa.rb=${caskVer} vs nsh.json=${nshJson.version}`);
  } else {
    pass(`Homebrew Cask names release ${caskVer} (app is ${nshJson.version})`);
  }
}

// 10. Explicit `key` prop on all <Each> lists (AGENTS.md §4)
const unkeyedEachHits: string[] = [];
for (const file of srcFiles.filter((f) => f.endsWith(".tsx"))) {
  const txt = fs.readFileSync(file, "utf8");
  for (const m of txt.matchAll(/<Each\b([^>]*)>/g)) {
    if (!/\bkey\s*=/.test(m[1])) {
      unkeyedEachHits.push(path.relative(root, file));
      break;
    }
  }
}
if (unkeyedEachHits.length > 0) {
  fail(`Unkeyed <Each> found in: ${unkeyedEachHits.join(", ")}`);
} else {
  pass("All <Each> lists declare explicit key props");
}

// 11. Syntax-validate EMBEDDED_GATEWAY_SCRIPT with Bun.Transpiler + version parity
try {
  const { EMBEDDED_GATEWAY_SCRIPT } = (await import(
    path.join(root, "src/gateway-script.ts")
  )) as { EMBEDDED_GATEWAY_SCRIPT: string };
  const transpiler = new Bun.Transpiler({ loader: "js" });
  transpiler.transformSync(EMBEDDED_GATEWAY_SCRIPT);
  if (!EMBEDDED_GATEWAY_SCRIPT.includes(`version: "${nshJson.version}"`)) {
    fail(`Embedded gateway MCP serverInfo version drift (expected "${nshJson.version}")`);
  } else {
    pass(
      `Embedded gateway script syntax & version valid (${EMBEDDED_GATEWAY_SCRIPT.split("\n").length} lines, v${nshJson.version})`,
    );
  }
} catch (err) {
  fail(`Embedded gateway script syntax error: ${err instanceof Error ? err.message : String(err)}`);
}

// 12. Validate relay/src/index.ts TypeScript syntax & zero type escapes
const relayEntry = path.join(root, "relay/src/index.ts");
if (fs.existsSync(relayEntry)) {
  try {
    const relaySrc = fs.readFileSync(relayEntry, "utf8");
    if (escapeRe.test(relaySrc)) {
      fail("TypeScript type escape found in relay/src/index.ts");
    } else {
      const tsTranspiler = new Bun.Transpiler({ loader: "ts" });
      tsTranspiler.transformSync(relaySrc);
      pass(`Relay Worker TypeScript syntax & zero-escape valid (${relaySrc.split("\n").length} lines)`);
    }
  } catch (err) {
    fail(`Relay Worker syntax error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

if (failures > 0) {
  process.exit(1);
}
