#!/usr/bin/env bun
/**
 * Publishes the app's code as an update that installed apps load without a new download.
 * Usually run by the "Publish app update" workflow; `docs/publish-app-updates.md` has the setup.
 *
 * Usage:
 *   bun scripts/publish-ota.ts               # sign, deploy and check the live feed
 *   bun scripts/publish-ota.ts --no-deploy   # only sign, into apps/ota/dist/
 *   bun scripts/publish-ota.ts --deploy      # only deploy apps/ota/dist/ and check the live feed
 *   bun scripts/publish-ota.ts --installer   # check that apps/stoa/nsh.json's build can go into an installer
 *   bun scripts/publish-ota.ts --status      # inspect the live feed, Worker takeover, and apps/stoa/nsh.json build
 *
 * Signs only a clean `main` that equals `origin/main` and passes every check. The build number
 * follows the live feed, so nothing has to be committed afterwards.
 */

import * as crypto from "node:crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const root = path.resolve(import.meta.dir, "..");
const appDir = path.join(root, "apps", "stoa");
const nshJsonPath = path.join(appDir, "nsh.json");
const distDir = path.join(root, "apps", "ota", "dist");
const otaDir = path.join(distDir, "ota");
const keyDir = process.env.STOA_OTA_KEY_DIR || path.join(os.homedir(), ".stoa-keys");
const baseUrl = (process.env.STOA_OTA_BASE_URL || "https://stoa.chaxus.com/ota").replace(/\/+$/, "");

const args = process.argv.slice(2);
const skipVerify = args.includes("--skip-verify");
const modeArgs = args.filter((a) => a !== "--skip-verify");
const mode = modeArgs[0] ?? "";
if (modeArgs.length > 1 || !["", "--no-deploy", "--deploy", "--installer", "--status"].includes(mode)) {
  console.error(`Unknown option: ${args.join(" ")} (expected [--no-deploy | --deploy | --installer | --status] [--skip-verify])`);
  process.exit(1);
}

const sha256 = (data: ArrayBuffer | Uint8Array): string =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

interface LiveFeed {
  id: string;
  version?: string;
  package: {
    version?: string;
    build: number;
    url: string;
    sha256: string;
    size?: number;
    minRuntime?: string;
    deltas?: Array<{ from: string; url: string }>;
  };
}

/** Compares what the feed serves with what was signed. A deploy can take a moment to show. */
async function checkLive(): Promise<void> {
  const signed = fs.readFileSync(path.join(otaDir, "latest.json"));
  const { package: pkg } = JSON.parse(signed.toString()) as LiveFeed;
  const names = [
    "latest.json",
    ...fs.readdirSync(otaDir).filter((f) => f === "latest.json.sig" || f.startsWith(path.basename(pkg.url))),
  ];
  let wrong: string[] = names;
  for (let attempt = 0; attempt < 12 && wrong.length > 0; attempt++) {
    if (attempt > 0) await Bun.sleep(5000);
    const matches = await Promise.all(
      wrong.map(async (name) => {
        const res = await fetch(`${baseUrl}/${name}`, { cache: "no-store" }).catch(() => null);
        if (!res?.ok || res.headers.get("x-stoa-feed") !== "ota") return false;
        return sha256(await res.arrayBuffer()) === sha256(fs.readFileSync(path.join(otaDir, name)));
      }),
    );
    wrong = wrong.filter((_, i) => !matches[i]);
  }
  if (wrong.length > 0) {
    console.error(`The live feed does not serve what was signed: ${wrong.join(", ")}`);
    process.exit(1);
  }
  console.log(`✓ Live: ${baseUrl}/latest.json serves build #${pkg.build}`);
}

const env = {
  ...process.env,
  PATH: `${process.env.PATH ?? ""}:${os.homedir()}/.bun/bin:${os.homedir()}/.nsh/bin:/opt/homebrew/bin:/usr/local/bin`,
};

const abort = (message: string, code = 1): never => {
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

const nshJson = JSON.parse(fs.readFileSync(nshJsonPath, "utf8")) as {
  id: string;
  version: string;
  build: number;
  updater?: { publicKey?: string };
};

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const NSH_MANIFEST_DOMAIN = Buffer.from("nsh-updater-manifest\0");

function verifyManifestSignature(manifest: Uint8Array, sigBytes: Uint8Array, publicKeyB64: string): boolean {
  try {
    const rawKey = Buffer.from(publicKeyB64.trim(), "base64");
    if (rawKey.length !== 32) return false;
    const keyObj = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, rawKey]),
      format: "der",
      type: "spki",
    });
    // NSH signs `nsh-updater-manifest\0 || latest.json` with Ed25519 (base64-encoded 64 bytes in latest.json.sig)
    const rawSig =
      sigBytes.length === 64
        ? Buffer.from(sigBytes)
        : Buffer.from(new TextDecoder().decode(sigBytes).trim(), "base64");
    if (rawSig.length !== 64) return false;
    return crypto.verify(null, Buffer.concat([NSH_MANIFEST_DOMAIN, Buffer.from(manifest)]), keyObj, rawSig);
  } catch {
    return false;
  }
}

const download = async (name: string): Promise<Uint8Array | null> => {
  const res = await fetch(`${baseUrl}/${name}`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) abort(`${baseUrl}/${name} answered ${res.status}.`);
  return new Uint8Array(await res.arrayBuffer());
};

async function readLiveFeed(): Promise<LiveFeed> {
  const [manifest, sig] = await Promise.all([download("latest.json"), download("latest.json.sig")]);
  if (!manifest) return abort(`No live feed at ${baseUrl}: its build number is needed to go on from.`);
  const pubKey = nshJson.updater?.publicKey;
  if (pubKey && (!sig || !verifyManifestSignature(manifest, sig, pubKey))) {
    abort(`Live feed signature missing or invalid at ${baseUrl}/latest.json.sig against nsh.json updater.publicKey.`);
  }
  const live = JSON.parse(new TextDecoder().decode(manifest)) as LiveFeed;
  if (live.id !== nshJson.id || !Number.isSafeInteger(live.package?.build)) {
    abort(`Unexpected live feed: ${live.id} build ${live.package?.build}.`);
  }
  return live;
}

async function deploy(): Promise<void> {
  const signed = JSON.parse(fs.readFileSync(path.join(otaDir, "latest.json"), "utf8")) as LiveFeed;
  // Someone may have published since this was signed, and a build number must never be used twice
  const { build } = (await readLiveFeed()).package;
  if (signed.package.build <= build) {
    abort(`Refusing to deploy build #${signed.package.build}: #${build} is live already. Run it again.`);
  }
  console.log("==> Deploying the update feed (Cloudflare Workers)...");
  run(["bun", "run", "deploy:ota"]);
  await checkLive();
}

if (mode === "--deploy") {
  await deploy();
  process.exit(0);
}

if (mode === "--status") {
  const res = await fetch(`${baseUrl}/latest.json`, { cache: "no-store" });
  if (!res.ok) abort(`${baseUrl}/latest.json answered ${res.status}.`);
  const feedHeader = res.headers.get("x-stoa-feed");
  const live = (await res.json()) as LiveFeed;
  const liveBuild = live.package?.build ?? 0;
  const nextBuild = Math.max(liveBuild, Number(nshJson.build) || 0) + 1;
  const sizeKb = live.package?.size ? `${(live.package.size / 1024).toFixed(1)} KB` : "unknown";
  const deltas = live.package?.deltas?.length ?? 0;
  console.log(`Feed URL     : ${baseUrl}/latest.json`);
  console.log(`Served by    : ${feedHeader === "ota" ? "stoa-ota Worker (x-stoa-feed: ota)" : "legacy static site (not yet on stoa-ota Worker)"}`);
  console.log(`Live build   : v${live.package?.version ?? live.version ?? "?"} #${liveBuild} (${sizeKb}, ${deltas} delta patch${deltas === 1 ? "" : "es"}, minRuntime ${live.package?.minRuntime ?? "?"})`);
  console.log(`nsh.json     : v${nshJson.version} #${nshJson.build} (${nshJson.build > liveBuild ? "ready for installer" : `behind/equal to live #${liveBuild}`})`);
  console.log(`Next OTA     : #${nextBuild}`);
  process.exit(0);
}

if (mode === "--installer") {
  // Apps compare build numbers only: an installer behind the feed would run the feed's older code
  const { build } = (await readLiveFeed()).package;
  if (!(nshJson.build > build)) {
    abort(`nsh.json has build ${nshJson.build}, but update #${build} is live. Set "build" to ${build + 1} or more.`);
  }
  console.log(`✓ Installer build #${nshJson.build} is newer than the live update #${build}`);
  process.exit(0);
}

const releaseKey = path.join(keyDir, "release.secret");
const releaseCert = path.join(keyDir, "release.cert");
const manifestKey = path.join(keyDir, "manifest.secret");

for (const f of [releaseKey, releaseCert, manifestKey]) {
  if (!fs.existsSync(f)) {
    console.error(`Missing signing file: ${f}`);
    console.error("Copy the existing keys there. Installed apps refuse updates signed with new ones.");
    process.exit(1);
  }
}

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

const versions = ["package.json", "apps/stoa/package.json", "apps/stoa/nsh.json"].map((file) => {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, file), "utf8")) as { version: string };
  return { file, version };
});
if (new Set(versions.map((v) => v.version)).size > 1) {
  abort(`Refusing to sign: versions differ (${versions.map((v) => `${v.file} ${v.version}`).join(", ")}).`);
}

// The oldest nsh that has the APIs the source uses, as in package.json `engines`. Installed apps
// with an older runtime are not offered the update.
const minNsh = "0.11.1";
const nshVersion = capture(["nsh", "--version"]).split(/\s+/)[1] ?? "";
if (!/^\d+\.\d+\.\d+/.test(nshVersion) || Bun.semver.order(nshVersion, minNsh) < 0) {
  abort(`Refusing to sign: needs nsh ${minNsh} or newer, found ${nshVersion || "none"}.`);
}

if (!skipVerify) {
  run(["bun", "run", "verify:all"]);
  // The checks take minutes: make sure nothing changed under them.
  requirePublishedMain();
}

console.log("==> Reading the live feed");
const live = await readLiveFeed();
const liveBuild = live.package.build;
const buildNum = Math.max(liveBuild, Number(nshJson.build) || 0) + 1;
console.log(`==> Live is build #${liveBuild}, publishing #${buildNum} (v${nshJson.version})`);

// A deploy replaces every file, so the last two packages come along: apps update from them with
// a small patch, and a download that has already started can finish.
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(otaDir, { recursive: true });
fs.copyFileSync(path.join(root, "apps", "ota", "_headers"), path.join(distDir, "_headers"));
const existingPkgs: string[] = [];
for (const build of [liveBuild - 1, liveBuild]) {
  const name = `${nshJson.id}-${build}.nshpkg`;
  const data = await download(name);
  if (build === liveBuild && (!data || sha256(data) !== live.package.sha256)) {
    abort(`The live package ${name} is missing or differs from its manifest.`);
  }
  if (!data) continue;
  fs.writeFileSync(path.join(otaDir, name), data);
  existingPkgs.push(path.join(otaDir, name));
}

const outPkg = path.join(otaDir, `${nshJson.id}-${buildNum}.nshpkg`);

console.log(`==> Signing OTA package: ${path.basename(outPkg)}`);
run(
  [
    "nsh",
    "publish",
    "--key",
    releaseKey,
    "--cert",
    releaseCert,
    "--build",
    String(buildNum),
    "--min-runtime",
    minNsh,
    "--source-map",
    "none",
    "--strip-debug",
    "-o",
    outPkg,
  ],
  appDir,
);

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
run(manifestCmd, appDir);

const stat = fs.statSync(outPkg);
console.log(`✓ Built ${path.basename(outPkg)} (${(stat.size / 1024).toFixed(1)} KB)`);

if (mode === "--no-deploy") console.log(`✓ Signed files ready in ${distDir}`);
else await deploy();
