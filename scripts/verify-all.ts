#!/usr/bin/env bun
/**
 * Every check a change has to pass, several at a time: `bun run verify:all`.
 * The pre-push hook and scripts/publish-ota.ts run it too. AGENTS.md §2 describes it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.join(import.meta.dir, "..");
const MIN_NSH = "0.11.0";
const TIMEOUT_MS = 5 * 60_000;

const nshVersion = (bin: string): string =>
  Bun.spawnSync([bin, "--version"], { stderr: "ignore" }).stdout.toString().split(/\s+/)[1] ?? "";

/** The nsh on the PATH, or a newer one installed next to it in the home folder. */
function findNsh(): string {
  const home = os.homedir();
  const besides = fs
    .readdirSync(home)
    .filter((name) => /^\.nsh(-[\d.]+)?$/.test(name))
    .map((name) => path.join(home, name, "bin/nsh"));
  const found = [Bun.which("nsh"), ...besides].filter((bin): bin is string => Boolean(bin && fs.existsSync(bin)));
  const fitting = found.find((bin) => {
    const version = nshVersion(bin);
    return /^\d+\.\d+\.\d+/.test(version) && Bun.semver.order(version, MIN_NSH) >= 0;
  });
  if (fitting) return fitting;
  console.error(`✗ The checks need nsh ${MIN_NSH} or newer, found ${found.map(nshVersion).join(", ") || "none"}.`);
  process.exit(1);
}

const env = { ...process.env, PATH: `${path.dirname(findNsh())}${path.delimiter}${process.env.PATH ?? ""}` };

const run = (script: string) => ["bun", "run", script];
// The slowest first, so that none of them is left to run alone at the end
const checks: Array<{ name: string; command: string[] }> = [
  { name: "app tests", command: run("test") },
  { name: "gateway end to end", command: run("test:e2e") },
  { name: "gateway tests", command: run("test:gateway") },
  { name: "relay tests", command: run("test:relay") },
  { name: "agent evaluation", command: run("eval:harness") },
  { name: "app types", command: run("check") },
  { name: "package tests", command: run("test:packages") },
  { name: "site tests", command: run("test:site") },
  { name: "package types", command: run("typecheck:packages") },
  { name: "gateway, relay and site types", command: run("typecheck:apps") },
  { name: "script types", command: run("typecheck:scripts") },
  { name: "repository rules", command: run("verify") },
];

const failed: string[] = [];
const waiting = [...checks];
async function work(): Promise<void> {
  for (let check = waiting.shift(); check; check = waiting.shift()) {
    const startedAt = Date.now();
    const child = Bun.spawn(check.command, { cwd: root, env, stdout: "pipe", stderr: "pipe", timeout: TIMEOUT_MS });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const time = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
    if (code === 0) {
      console.log(`✓ ${check.name} (${time})`);
    } else {
      failed.push(check.name);
      // Hundreds of passed tests would hide the one that failed
      const told = `${out}\n${err}`.split("\n").filter((line) => !line.startsWith("✓"));
      console.error(`✗ ${check.name} (${time})\n${told.join("\n")}`);
    }
  }
}
// Half of the processors: some tests measure time
await Promise.all(Array.from({ length: Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2))) }, work));

if (failed.length > 0) {
  console.error(`✗ Failed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`✓ All ${checks.length} checks passed`);
