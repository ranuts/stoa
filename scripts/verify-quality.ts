#!/usr/bin/env bun
// Lightweight mechanical quality gate for Stoa (runs natively on Bun + TypeScript).
// Checks:
//  1. Locale key parity between apps/stoa/locales/en.json and apps/stoa/locales/zh-CN.json
//  2. Version parity across apps/stoa/nsh.json, apps/stoa/package.json, root package.json, and packages/*/package.json
//  3. Valid frontmatter in bundled apps/stoa/skills/*/SKILL.md
//  4. Bidirectional parity between changelogs/*.md and changelogs/README.md
//  5. Zero TypeScript type escapes (@ts-ignore, @ts-expect-error, as any)
//  6. Zero stray .js / .mjs / .cjs files in repository source & scripts
import fs from "node:fs";
import path from "node:path";
import { GENERATED_FILE, generateGatewayScript } from "../apps/gateway/build";
import { BUNDLED_SKILL_DOCS } from "../apps/stoa/src/bundled-skills";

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

const en = JSON.parse(fs.readFileSync(path.join(root, "apps/stoa/locales/en.json"), "utf8")) as Record<string, unknown>;
const zh = JSON.parse(fs.readFileSync(path.join(root, "apps/stoa/locales/zh-CN.json"), "utf8")) as Record<string, unknown>;
const enKeys = new Set(flattenKeys(en));
const zhKeys = new Set(flattenKeys(zh));
const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k));
const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k));
if (missingInZh.length > 0 || missingInEn.length > 0) {
  fail(`Locale key drift: missing in zh-CN=[${missingInZh.join(", ")}], missing in en=[${missingInEn.join(", ")}]`);
} else {
  pass(`Locale key parity (${enKeys.size} keys matched across en.json & zh-CN.json)`);
}

// 2. Version parity across apps/stoa/nsh.json, apps/stoa/package.json, root package.json, and packages/*/package.json
const nshJson = JSON.parse(fs.readFileSync(path.join(root, "apps/stoa/nsh.json"), "utf8")) as {
  version: string;
  build?: number;
};
const versionedFiles = [
  "package.json",
  "apps/stoa/package.json",
  "packages/core/package.json",
  "packages/inference/package.json",
  "packages/eval/package.json",
].filter((rel) => fs.existsSync(path.join(root, rel)));
const versionMismatches: string[] = [];
for (const rel of versionedFiles) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, rel), "utf8")) as { version?: string };
  if (pkg.version !== nshJson.version) {
    versionMismatches.push(`${rel}=${pkg.version ?? "missing"}`);
  }
}
if (versionMismatches.length > 0) {
  fail(
    `Version mismatch against apps/stoa/nsh.json=${nshJson.version}: ${versionMismatches.join(", ")}`,
  );
} else {
  pass(`Version parity (${nshJson.version}, build ${nshJson.build ?? 0}, ${versionedFiles.length + 1} manifests)`);
}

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
  path.join(root, "apps/stoa/App.tsx"),
  ...scanFiles(path.join(root, "apps/stoa/src"), (name) => /\.(ts|tsx)$/.test(name)),
  ...scanFiles(path.join(root, "apps/gateway"), (name) => /\.ts$/.test(name)),
  ...(fs.existsSync(path.join(root, "apps/relay"))
    ? scanFiles(path.join(root, "apps/relay"), (name) => /\.ts$/.test(name))
    : []),
  ...(fs.existsSync(path.join(root, "apps/site/src"))
    ? scanFiles(path.join(root, "apps/site/src"), (name) => /\.(ts|tsx)$/.test(name))
    : []),
  ...(fs.existsSync(path.join(root, "apps/site/scripts"))
    ? scanFiles(path.join(root, "apps/site/scripts"), (name) => /\.ts$/.test(name))
    : []),
  ...(fs.existsSync(path.join(root, "packages"))
    ? scanFiles(path.join(root, "packages"), (name) => /\.ts$/.test(name))
    : []),
  ...(fs.existsSync(path.join(root, "scripts"))
    ? scanFiles(path.join(root, "scripts"), (name) => /\.ts$/.test(name))
    : []),
];

// 3. Validate bundled apps/stoa/skills/*/SKILL.md frontmatter + runtime parity with bundled-skills.ts
const skillsDir = path.join(root, "apps/stoa/skills");
if (fs.existsSync(skillsDir)) {
  const skillFolders = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."));
  const bundledMap = new Map(BUNDLED_SKILL_DOCS.map((d) => [d.id, d.raw.trim()]));
  const diskNonArtifactIds = new Set<string>();
  let validSkills = 0;
  for (const folder of skillFolders) {
    const mdPath = path.join(skillsDir, folder.name, "SKILL.md");
    if (!fs.existsSync(mdPath)) {
      fail(`Missing SKILL.md in apps/stoa/skills/${folder.name}`);
      continue;
    }
    const content = fs.readFileSync(mdPath, "utf8").trim();
    if (!content.startsWith("---") || !content.includes("name:")) {
      fail(`Invalid SKILL.md frontmatter in apps/stoa/skills/${folder.name}/SKILL.md`);
      continue;
    }
    validSkills++;
    if (folder.name !== "artifact") {
      diskNonArtifactIds.add(folder.name);
      const embedded = bundledMap.get(folder.name);
      if (embedded === undefined) {
        fail(`Bundled skill missing from apps/stoa/src/bundled-skills.ts: ${folder.name}`);
      } else if (embedded !== content) {
        fail(`Bundled skill drift between apps/stoa/skills/${folder.name}/SKILL.md and apps/stoa/src/bundled-skills.ts`);
      }
    }
  }
  for (const id of bundledMap.keys()) {
    if (!diskNonArtifactIds.has(id)) {
      fail(`Stale entry in apps/stoa/src/bundled-skills.ts without apps/stoa/skills/${id}/SKILL.md`);
    }
  }
  if (validSkills > 0) {
    pass(`Validated ${validSkills} bundled skills/*/SKILL.md files & runtime parity`);
  }
}

// 4. Changelog directory <-> changelogs/README.md bidirectional parity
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

// 5. Zero TypeScript type escapes (@ts-ignore, @ts-expect-error, as any)
const escapeHits: string[] = [];
const escapeRe = /@ts-ignore|@ts-expect-error|\bas any\b/;
for (const file of srcFiles) {
  if (file === path.join(root, "scripts/verify-quality.ts")) continue;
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

// 6. Zero legacy JavaScript (.js / .mjs / .cjs) files in project source & scripts
const strayJsFiles = scanFiles(root, (name) => /\.(js|mjs|cjs)$/.test(name)).map((f) =>
  path.relative(root, f),
);
if (strayJsFiles.length > 0) {
  fail(`Stray JS file(s) found (use Bun + TypeScript instead): ${strayJsFiles.join(", ")}`);
} else {
  pass("Zero legacy .js/.mjs/.cjs files (100% TypeScript + Bun)");
}

// 7. Zero Tailwind CSS arbitrary-value JIT syntax ([...]) — enforce standard Tailwind design tokens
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

// 8. Explicit `key` prop on all <Each> lists (AGENTS.md §4)
const unkeyedEachHits: string[] = [];
for (const file of srcFiles.filter((f) => f.endsWith(".tsx"))) {
  const txt = fs.readFileSync(file, "utf8");
  for (const m of txt.matchAll(/<Each\b((?:=>|[^>])*)>/g)) {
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

// 9. Syntax-validate EMBEDDED_GATEWAY_SCRIPT with Bun.Transpiler + version parity
try {
  const { EMBEDDED_GATEWAY_SCRIPT } = (await import(
    path.join(root, "apps/stoa/src/gateway-script.ts")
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

// 10. Validate apps/relay/src/index.ts TypeScript syntax & zero type escapes
const relayEntry = path.join(root, "apps/relay/src/index.ts");
if (fs.existsSync(relayEntry)) {
  try {
    const relaySrc = fs.readFileSync(relayEntry, "utf8");
    if (escapeRe.test(relaySrc)) {
      fail("TypeScript type escape found in apps/relay/src/index.ts");
    } else {
      const tsTranspiler = new Bun.Transpiler({ loader: "ts" });
      tsTranspiler.transformSync(relaySrc);
      pass(`Relay Worker TypeScript syntax & zero-escape valid (${relaySrc.split("\n").length} lines)`);
    }
  } catch (err) {
    fail(`Relay Worker syntax error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// 11. Enforce unidirectional architecture boundary: apps/stoa/src/inference/** must not import harness/UI/store/controllers
const inferencePrefix = path.join(root, "apps/stoa/src/inference") + path.sep;
const forbiddenInferenceImportRe =
  /\b(?:from|import)\s*(?:\(\s*)?["'](?:\.\.?\/)+(?:harness|components|controllers|store)(?:\/|["'])/;
const boundaryViolations: string[] = [];
for (const file of srcFiles) {
  if (!file.startsWith(inferencePrefix) || file.endsWith(".test.ts")) continue;
  const text = fs.readFileSync(file, "utf8");
  if (forbiddenInferenceImportRe.test(text)) {
    boundaryViolations.push(path.relative(root, file));
  }
}
if (boundaryViolations.length > 0) {
  fail(
    `Architecture boundary violation: apps/stoa/src/inference/ imports harness/UI/store/controllers in: ${boundaryViolations.join(", ")}`,
  );
} else {
  pass("Inference layer boundary clean (zero imports from harness/components/controllers/store)");
}

// 12. Enforce zero nsh / node / apps runtime coupling inside pure workspace packages (@stoa/core & @stoa/inference)
const purePkgDirs = [
  path.join(root, "packages/core/src"),
  path.join(root, "packages/inference/src"),
];
const forbiddenPureImportRe =
  /\b(?:from|import)\s*(?:\(\s*)?["'](?:nsh(?:\/[^"']*)?|node:[^"']+|(?:fs(?:\/promises)?|path|os|crypto|child_process|http|https|net|tls|stream|url|util|buffer|worker_threads|zlib|process)|(?:\.\.\/)+(?:src|apps)\/)|\bcrypto\.createHash\b/;
const pureViolations: string[] = [];
for (const dir of purePkgDirs) {
  if (!fs.existsSync(dir)) continue;
  for (const file of scanFiles(dir, (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".spec.ts"))) {
    const text = fs.readFileSync(file, "utf8");
    if (forbiddenPureImportRe.test(text)) {
      pureViolations.push(path.relative(root, file));
    }
  }
}
if (pureViolations.length > 0) {
  fail(`Pure workspace package boundary violation (nsh/node/process/apps/crypto.createHash) in: ${pureViolations.join(", ")}`);
} else {
  pass("Pure workspace packages clean (@stoa/core & @stoa/inference have zero nsh/node/process/apps coupling)");
}

// 13. The generated gateway script matches its sources
if (fs.readFileSync(GENERATED_FILE, "utf8") === (await generateGatewayScript())) {
  pass("Gateway script is up to date");
} else {
  fail("apps/stoa/src/gateway-script.ts is stale: run `bun apps/gateway/build.ts`");
}

if (failures > 0) {
  process.exit(1);
}
