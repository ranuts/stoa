#!/usr/bin/env bun
/**
 * One-command OTA Hot-Update publisher for Stoa (`nsh publish` -> Cloudflare `stoa.chaxus.com/ota/`).
 *
 * Usage:
 *   bun scripts/publish-ota.ts               # bump build, sign .nshpkg + latest.json, deploy to Cloudflare
 *   bun scripts/publish-ota.ts --no-bump     # keep current nsh.json build number
 *   bun scripts/publish-ota.ts --no-deploy   # build & sign locally into site/public/ota/ without deploying
 *
 * Signs only a clean `main` that equals `origin/main` and passes every check. Commit and push
 * the bumped nsh.json afterwards: the next run refuses a dirty tree.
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
const unknownArgs = [...args].filter((a) => a !== "--no-bump" && a !== "--no-deploy");
if (unknownArgs.length > 0) {
  console.error(`Unknown option: ${unknownArgs.join(", ")} (expected --no-bump or --no-deploy)`);
  process.exit(1);
}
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

const env = {
  ...process.env,
  PATH: `${os.homedir()}/.bun/bin:${os.homedir()}/.nsh/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
};

/** nsh.json as it was before the bump, put back when a later step fails before deploying. */
let unbumpedNshJson: string | null = null;

const abort = (message: string, code = 1): never => {
  if (unbumpedNshJson !== null) {
    fs.writeFileSync(nshJsonPath, unbumpedNshJson);
    console.error("Restored the previous build number in nsh.json.");
  }
  console.error(message);
  process.exit(code);
};

const run = (cmd: string[], cwd = root) => {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit", env });
  if (proc.exitCode !== 0) abort(`Command failed (${proc.exitCode}): ${cmd.join(" ")}`, proc.exitCode || 1);
};

const capture = (cmd: string[]): string => {
  const proc = Bun.spawnSync(cmd, { cwd: root, stdout: "pipe", stderr: "inherit", env });
  if (proc.exitCode !== 0) abort(`Command failed (${proc.exitCode}): ${cmd.join(" ")}`, proc.exitCode || 1);
  return proc.stdout.toString().trim();
};

const requirePublishedMain = () => {
  const dirty = capture(["git", "status", "--porcelain"]);
  if (dirty) abort(`Refusing to sign: the working tree has uncommitted changes.\n${dirty}`);
  const branch = capture(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") abort(`Refusing to sign: on ${branch}, not main.`);
  if (capture(["git", "rev-parse", "HEAD"]) !== capture(["git", "rev-parse", "origin/main"])) {
    abort("Refusing to sign: main and origin/main differ. Pull or push first.");
  }
};

console.log("==> Checking the source to publish");
capture(["git", "fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
requirePublishedMain();

const versions = ["package.json", "nsh.json", "site/package.json"].map((file) => {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, file), "utf8")) as { version: string };
  return { file, version };
});
if (new Set(versions.map((v) => v.version)).size > 1) {
  abort(`Refusing to sign: versions differ (${versions.map((v) => `${v.file} ${v.version}`).join(", ")}).`);
}

// The oldest nsh that has the APIs the source uses, as in package.json `engines`.
const minNsh = "0.11.0";
const nshVersion = capture(["nsh", "--version"]).split(/\s+/)[1] ?? "";
if (!/^\d+\.\d+\.\d+/.test(nshVersion) || Bun.semver.order(nshVersion, minNsh) < 0) {
  abort(`Refusing to sign: needs nsh ${minNsh} or newer, found ${nshVersion || "none"}.`);
}

run(["bun", "scripts/verify-quality.ts"]);
run(["bun", "run", "test:e2e"]);
run(["nsh", "check"]);
run(["nsh", "test"]);
// The checks take minutes: make sure nothing changed under them.
requirePublishedMain();

const nshJson = JSON.parse(fs.readFileSync(nshJsonPath, "utf8")) as {
  id: string;
  version: string;
  build: number;
};

if (!noBump) {
  unbumpedNshJson = fs.readFileSync(nshJsonPath, "utf8");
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

// From here the package exists under its build number, so the bump stays.
const bumped = unbumpedNshJson !== null;
unbumpedNshJson = null;
if (bumped) console.log(`==> Commit and push nsh.json (build #${buildNum}) before the next publish.`);

if (!noDeploy) {
  console.log("==> Building & deploying stoa.chaxus.com (Cloudflare Workers)...");
  run(["bun", "run", "deploy"], path.join(root, "site"));
  console.log(`✓ Live OTA feed: ${baseUrl}/latest.json (v${nshJson.version} #${buildNum})`);
} else {
  console.log(`✓ Local OTA artifacts ready in ${otaDir}`);
}
