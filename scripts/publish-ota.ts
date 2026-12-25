#!/usr/bin/env bun
/**
 * One-command OTA Hot-Update publisher for Stoa (`nsh publish` -> Cloudflare `stoa.chaxus.com/ota/`).
 *
 * Usage:
 *   bun scripts/publish-ota.ts               # bump build, sign .nshpkg + latest.json, deploy to Cloudflare
 *   bun scripts/publish-ota.ts --no-bump     # keep current nsh.json build number
 *   bun scripts/publish-ota.ts --no-deploy   # build & sign locally into site/public/ota/ without deploying
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const root = path.resolve(import.meta.dir, "..");
const nshJsonPath = path.join(root, "nsh.json");
const otaDir = path.join(root, "site", "public", "ota");
const keyDir = process.env.STOA_OTA_KEY_DIR || path.join(os.homedir(), ".stoa-keys");
const baseUrl = (process.env.STOA_OTA_BASE_URL || "https://stoa.chaxus.com/ota").replace(/\/+$/, "");

const args = new Set(process.argv.slice(2));
const noBump = args.has("--no-bump");
const noDeploy = args.has("--no-deploy");

const releaseKey = path.join(keyDir, "release.secret");
const releaseCert = path.join(keyDir, "release.cert");
const manifestKey = path.join(keyDir, "manifest.secret");

for (const f of [releaseKey, releaseCert, manifestKey]) {
  if (!fs.existsSync(f)) {
    console.error(`Missing signing file: ${f}`);
    console.error("Generate keys first with nsh keygen & nsh certify into ~/.stoa-keys/");
    process.exit(1);
  }
}

const nshJson = JSON.parse(fs.readFileSync(nshJsonPath, "utf8")) as {
  id: string;
  version: string;
  build: number;
};

if (!noBump) {
  nshJson.build = (Number(nshJson.build) || 1) + 1;
  fs.writeFileSync(nshJsonPath, `${JSON.stringify(nshJson, null, 2)}\n`);
  console.log(`==> Bumped nsh.json build -> #${nshJson.build} (v${nshJson.version})`);
}

const buildNum = Number(nshJson.build) || 1;
fs.mkdirSync(otaDir, { recursive: true });

// Keep previous .nshpkg files sorted numerically for binary delta patches (prune older than last 3)
const parsePkgBuild = (name: string): number => {
  const m = /-(\d+)\.nshpkg$/.exec(name);
  return m ? Number(m[1]) : 0;
};
const sortedPrevPkgs = fs
  .readdirSync(otaDir)
  .filter((f) => f.endsWith(".nshpkg") && parsePkgBuild(f) > 0 && parsePkgBuild(f) !== buildNum)
  .sort((a, b) => parsePkgBuild(a) - parsePkgBuild(b));
for (const stale of sortedPrevPkgs.slice(0, Math.max(0, sortedPrevPkgs.length - 3))) {
  fs.rmSync(path.join(otaDir, stale), { force: true });
}
// Prune stale .nshpatch files belonging to older builds
for (const f of fs.readdirSync(otaDir)) {
  if (f.endsWith(".nshpatch") && !f.startsWith(`${nshJson.id}-${buildNum}.nshpkg.`)) {
    fs.rmSync(path.join(otaDir, f), { force: true });
  }
}
const existingPkgs = sortedPrevPkgs.slice(-2).map((f) => path.join(otaDir, f));

const outPkg = path.join(otaDir, `${nshJson.id}-${buildNum}.nshpkg`);

const run = (cmd: string[], cwd = root) => {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      PATH: `${os.homedir()}/.bun/bin:${os.homedir()}/.nsh/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
    },
  });
  if (proc.exitCode !== 0) {
    console.error(`Command failed (${proc.exitCode}): ${cmd.join(" ")}`);
    process.exit(proc.exitCode || 1);
  }
};

console.log(`==> Signing OTA package: ${path.basename(outPkg)}`);
run([
  "nsh",
  "publish",
  "--key",
  releaseKey,
  "--cert",
  releaseCert,
  "--build",
  String(buildNum),
  "--source-map",
  "none",
  "--strip-debug",
  "-o",
  outPkg,
]);

const manifestCmd = [
  "nsh",
  "update-manifest",
  "--package",
  outPkg,
  "--key",
  manifestKey,
  "--base-url",
  baseUrl,
  "-o",
  otaDir,
];
for (const prev of existingPkgs) {
  manifestCmd.push("--previous-package", prev);
}

console.log(`==> Signing update manifest: ${baseUrl}/latest.json`);
run(manifestCmd);

const stat = fs.statSync(outPkg);
console.log(`✓ Built ${path.basename(outPkg)} (${(stat.size / 1024).toFixed(1)} KB)`);

if (!noDeploy) {
  console.log("==> Building & deploying stoa.chaxus.com (Cloudflare Workers)...");
  run(["bun", "run", "deploy"], path.join(root, "site"));
  console.log(`✓ Live OTA feed: ${baseUrl}/latest.json (v${nshJson.version} #${buildNum})`);
} else {
  console.log(`✓ Local OTA artifacts ready in ${otaDir}`);
}
