#!/usr/bin/env bun
/**
 * Lightweight `stoa` CLI & Agent-to-Agent self-discovery helper (inspired by
 * Kiteline's `guide` + `doctor` + structured `--json` CLI pattern).
 *
 * Usage:
 *   bun run stoa -- guide
 *   bun run stoa -- status [--json]
 *   bun run stoa -- doctor [--json]
 *   bun run stoa -- ports [--json]
 *   bun run stoa -- sim list|boot|open|screenshot [--json]
 */

import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import os from "node:os";
import {
  parseLsofListeningPorts,
  parseNetstatListeningPorts,
  parseSsListeningPorts,
  type LocalDevPort,
} from "../packages/core/src/dev-ports";
import { maskSecretsForCloud } from "../packages/core/src/secret-mask";

const DEFAULT_GATEWAY_URL = process.env.STOA_GATEWAY_URL || "http://127.0.0.1:11435";

interface CmdResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCmd(cmd: string, args: string[], timeoutMs = 4000): Promise<CmdResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code =
        err && typeof (err as { code?: unknown }).code === "number"
          ? ((err as { code: number }).code)
          : err
            ? 1
            : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

async function whichBin(name: string): Promise<string | null> {
  const finder = process.platform === "win32" ? "where" : "which";
  const res = await runCmd(finder, [name], 2000);
  if (res.code !== 0) return null;
  return res.stdout.trim().split(/\r?\n/)[0]?.trim() || null;
}

async function probeGatewayHealth(): Promise<{
  reachable: boolean;
  url: string;
  data?: Record<string, unknown>;
}> {
  try {
    const res = await fetch(`${DEFAULT_GATEWAY_URL}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { reachable: false, url: DEFAULT_GATEWAY_URL };
    const data = (await res.json()) as Record<string, unknown>;
    return { reachable: true, url: DEFAULT_GATEWAY_URL, data };
  } catch {
    return { reachable: false, url: DEFAULT_GATEWAY_URL };
  }
}

async function discoverPorts(): Promise<LocalDevPort[]> {
  if (process.platform === "win32") {
    const res = await runCmd("netstat.exe", ["-ano", "-p", "TCP"], 3000);
    return res.code === 0 ? parseNetstatListeningPorts(res.stdout) : [];
  }
  const lsofBin = (await whichBin("lsof")) ?? "/usr/sbin/lsof";
  const lsof = await runCmd(lsofBin, ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], 3000);
  if (lsof.code === 0 && lsof.stdout.trim()) return parseLsofListeningPorts(lsof.stdout);
  if (process.platform === "linux") {
    const ss = await runCmd("ss", ["-tlnpH"], 3000);
    if (ss.code === 0 && ss.stdout.trim()) return parseSsListeningPorts(ss.stdout);
  }
  return [];
}

interface SimItem {
  id: string;
  name: string;
  platform: "ios" | "android";
  runtime: string;
  state: "booted" | "shutdown";
}

async function listSimulators(): Promise<SimItem[]> {
  const out: SimItem[] = [];
  if (process.platform === "darwin") {
    const sim = await runCmd("/usr/bin/xcrun", ["simctl", "list", "devices", "available", "-j"], 4000);
    if (sim.code === 0 && sim.stdout.trim()) {
      try {
        const parsed = JSON.parse(sim.stdout) as {
          devices?: Record<string, Array<{ udid?: string; name?: string; state?: string; isAvailable?: boolean }>>;
        };
        for (const [runtimeKey, devs] of Object.entries(parsed.devices ?? {})) {
          const match = /SimRuntime\.iOS-(\d+)-(\d+)/i.exec(runtimeKey);
          if (!match) continue;
          const runtime = `iOS ${match[1]}.${match[2]}`;
          for (const d of devs) {
            if (!d.udid || !d.name || d.isAvailable === false) continue;
            out.push({
              id: d.udid,
              name: d.name,
              platform: "ios",
              runtime,
              state: d.state === "Booted" ? "booted" : "shutdown",
            });
          }
        }
      } catch {
        // ignore malformed simctl output
      }
    }
  }
  const adb = await whichBin("adb");
  if (adb) {
    const res = await runCmd(adb, ["devices", "-l"], 3000);
    if (res.code === 0) {
      for (const line of res.stdout.split(/\r?\n/).slice(1)) {
        const m = /^(\S+)\s+device\b(.*)$/.exec(line.trim());
        if (!m) continue;
        const model = /model:(\S+)/.exec(m[2] ?? "")?.[1]?.replace(/_/g, " ") ?? m[1];
        out.push({ id: m[1], name: model, platform: "android", runtime: "Android", state: "booted" });
      }
    }
  }
  return out.sort((a, b) => (a.state === b.state ? 0 : a.state === "booted" ? -1 : 1));
}

export function buildGuideText(): string {
  return [
    "# Stoa CLI Guide (Agent-to-Agent Self-Discovery)",
    "",
    "Use `stoa` (or `bun run stoa -- <command>`) to inspect the local Stoa workbench,",
    "check environment health, discover running dev servers, and interact with local",
    "iOS/Android simulators. Always pass `--json` when parsing output programmatically.",
    "",
    "## Security Rules",
    "- Never print API keys, Bearer tokens, companion secrets, or full process env.",
    "- Never modify user shell profiles or Stoa config files without explicit approval.",
    "",
    "## Commands",
    "- `stoa status --json`         Check Local Gateway health (:11435) and platform info.",
    "- `stoa doctor --json`         Audit Bun, nsh, llama-server, whisper, ffmpeg, git, simulators, and ports.",
    "- `stoa ports --json`          Zero-probe OS snapshot of active local dev servers (`127.0.0.1` / `*`).",
    "- `stoa sim list --json`       List available local iOS Simulators and Android ADB devices.",
    "- `stoa sim boot [id] --json`  Boot an iOS Simulator (defaults to newest booted/iPhone) and open Simulator.app.",
    "- `stoa sim open <url> --json` Open a local dev URL (e.g. http://127.0.0.1:5173) inside the booted simulator.",
    "- `stoa sim screenshot [path]` Capture the booted simulator screen to a PNG file.",
  ].join("\n");
}

async function runDoctor() {
  const bins = ["bun", "nsh", "git", "gh", "llama-server", "whisper-cli", "ffmpeg", "adb", "maestro", "adeck", "claude", "codex"];
  const [gw, ports, sims, ...resolved] = await Promise.all([
    probeGatewayHealth(),
    discoverPorts(),
    listSimulators(),
    ...bins.map(async (b) => ({ name: b, path: await whichBin(b) })),
  ]);
  const checks = [
    {
      id: "gateway",
      status: gw.reachable ? "ok" : "info",
      detail: gw.reachable ? `Reachable at ${gw.url}` : `Not running at ${gw.url}`,
    },
    ...resolved.map((b) => ({
      id: `bin:${b.name}`,
      status: b.path ? "ok" : b.name === "bun" || b.name === "git" ? "warn" : "info",
      detail: b.path ?? "not found in PATH",
    })),
    {
      id: "simulators",
      status: sims.length > 0 ? "ok" : "info",
      detail: `${sims.length} available (${sims.filter((s) => s.state === "booted").length} booted)`,
    },
    {
      id: "dev_ports",
      status: ports.length > 0 ? "ok" : "info",
      detail: ports.length > 0 ? ports.map((p) => `${p.process}:${p.port}`).join(", ") : "none",
    },
  ];
  return {
    platform: process.platform,
    arch: process.arch,
    checkedAt: new Date().toISOString(),
    checks,
  };
}

function emit(asJson: boolean, payload: unknown, plainText?: string, isError = false): void {
  const out = asJson
    ? maskSecretsForCloud(JSON.stringify(payload, null, 2)).text
    : maskSecretsForCloud(plainText ?? JSON.stringify(payload, null, 2)).text;
  if (isError && !asJson) console.error(out);
  else console.log(out);
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const asJson = rawArgs.includes("--json");
  const args = rawArgs.filter((a) => a !== "--json");
  const cmd = args[0] ?? "guide";

  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    const pkgRaw = await fs.readFile(new URL("../package.json", import.meta.url), "utf8").catch(() => "{}");
    const version = (JSON.parse(pkgRaw) as { version?: string }).version ?? "0.0.0";
    emit(asJson, { ok: true, name: "stoa", version }, `stoa v${version}`);
    return;
  }

  if (cmd === "guide" || cmd === "--help" || cmd === "-h" || cmd === "help") {
    const text = buildGuideText();
    emit(asJson, { guide: text }, text);
    return;
  }

  if (cmd === "status") {
    const gw = await probeGatewayHealth();
    emit(
      asJson,
      { ok: true, platform: process.platform, gateway: gw },
      `Stoa Status (${process.platform})\nGateway: ${gw.reachable ? `online (${gw.url})` : `offline (${gw.url})`}`,
    );
    return;
  }

  if (cmd === "doctor") {
    const report = await runDoctor();
    const lines = [
      `Stoa Doctor (${report.platform}/${report.arch}) · ${report.checkedAt}`,
      ...report.checks.map((c) => `  [${c.status.toUpperCase()}] ${c.id}: ${c.detail}`),
    ];
    emit(asJson, report, lines.join("\n"));
    return;
  }

  if (cmd === "ports") {
    const ports = await discoverPorts();
    const lines =
      ports.length > 0
        ? ports.map((p) => `${p.url}  (${p.process}, pid=${p.pid}, ${p.scope})`)
        : ["No active local dev server ports detected."];
    emit(asJson, { ok: true, ports }, lines.join("\n"));
    return;
  }

  if (cmd === "sim") {
    const sub = args[1] ?? "list";
    if (sub === "list") {
      const devices = await listSimulators();
      const lines =
        devices.length > 0
          ? devices.map((d) => `[${d.platform.toUpperCase()}] ${d.name} (${d.runtime}) · ${d.state} · ${d.id}`)
          : ["No local iOS Simulators or Android ADB devices found."];
      emit(asJson, { ok: true, devices }, lines.join("\n"));
      return;
    }
    if (sub === "boot") {
      if (process.platform !== "darwin") {
        emit(asJson, { ok: false, error: "sim boot currently requires macOS Xcode Simulator" });
        process.exit(1);
      }
      const devices = await listSimulators();
      const targetId = args[2];
      const chosen =
        (targetId ? devices.find((d) => d.id === targetId || d.name === targetId) : null) ??
        devices.find((d) => d.platform === "ios" && d.state === "booted") ??
        devices.find((d) => d.platform === "ios" && /iphone/i.test(d.name)) ??
        devices.find((d) => d.platform === "ios");
      if (!chosen) {
        emit(asJson, { ok: false, error: "No iOS Simulator device found" });
        process.exit(1);
      }
      await runCmd("/usr/bin/xcrun", ["simctl", "boot", chosen.id], 15_000);
      await runCmd("/usr/bin/open", ["-a", "Simulator"], 5_000);
      const waitRes = await runCmd("/usr/bin/xcrun", ["simctl", "bootstatus", chosen.id, "-b"], 50_000);
      const ok = waitRes.code === 0;
      emit(
        asJson,
        { ok, device: { ...chosen, state: ok ? "booted" : chosen.state } },
        ok ? `Booted ${chosen.name} (${chosen.id})` : `Failed to boot ${chosen.name}: ${waitRes.stderr.trim()}`,
      );
      if (!ok) process.exit(1);
      return;
    }
    if (sub === "open") {
      const targetUrl = args[2];
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        emit(asJson, { ok: false, error: "Provide an http:// or https:// URL" }, "Error: Provide an http:// or https:// URL", true);
        process.exit(1);
      }
      const devices = await listSimulators();
      const bootedIos = process.platform === "darwin" ? devices.find((d) => d.platform === "ios" && d.state === "booted") : null;
      const bootedAndroid = devices.find((d) => d.platform === "android" && d.state === "booted");
      if (bootedIos) {
        const res = await runCmd("/usr/bin/xcrun", ["simctl", "openurl", bootedIos.id, targetUrl], 10_000);
        emit(
          asJson,
          { ok: res.code === 0, platform: "ios", url: targetUrl, error: res.code === 0 ? undefined : res.stderr.trim() },
          res.code === 0 ? `Opened ${targetUrl} in iOS Simulator (${bootedIos.name})` : `Failed: ${res.stderr.trim()}`,
          res.code !== 0,
        );
        if (res.code !== 0) process.exit(1);
        return;
      }
      if (bootedAndroid) {
        const adbPath = (await whichBin("adb")) ?? "adb";
        const res = await runCmd(adbPath, ["-s", bootedAndroid.id, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", targetUrl], 10_000);
        emit(
          asJson,
          { ok: res.code === 0, platform: "android", url: targetUrl, error: res.code === 0 ? undefined : res.stderr.trim() },
          res.code === 0 ? `Opened ${targetUrl} in Android Emulator (${bootedAndroid.name})` : `Failed: ${res.stderr.trim()}`,
          res.code !== 0,
        );
        if (res.code !== 0) process.exit(1);
        return;
      }
      emit(asJson, { ok: false, error: "No booted iOS Simulator or Android Emulator found." }, "Error: No booted iOS Simulator or Android Emulator found.", true);
      process.exit(1);
    }
    if (sub === "screenshot") {
      const outPath = args[2] || `${os.tmpdir()}/stoa-sim-${Date.now()}.png`;
      const devices = await listSimulators();
      const bootedIos = process.platform === "darwin" ? devices.find((d) => d.platform === "ios" && d.state === "booted") : null;
      const bootedAndroid = devices.find((d) => d.platform === "android" && d.state === "booted");
      if (bootedIos) {
        const res = await runCmd("/usr/bin/xcrun", ["simctl", "io", bootedIos.id, "screenshot", outPath], 10_000);
        const exists = res.code === 0 && (await fs.stat(outPath).then(() => true, () => false));
        emit(
          asJson,
          { ok: exists, platform: "ios", path: exists ? outPath : undefined, error: exists ? undefined : res.stderr.trim() },
          exists ? `Saved iOS simulator screenshot to ${outPath}` : `Failed: ${res.stderr.trim()}`,
          !exists,
        );
        if (!exists) process.exit(1);
        return;
      }
      if (bootedAndroid) {
        const adbPath = (await whichBin("adb")) ?? "adb";
        const proc = Bun.spawn([adbPath, "-s", bootedAndroid.id, "exec-out", "screencap", "-p"], { stdout: "pipe", stderr: "pipe" });
        const bytes = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
        const code = await proc.exited;
        const ok = code === 0 && bytes.length > 64;
        if (ok) await fs.writeFile(outPath, bytes);
        emit(
          asJson,
          { ok, platform: "android", path: ok ? outPath : undefined, error: ok ? undefined : "Android screencap failed" },
          ok ? `Saved Android simulator screenshot to ${outPath}` : "Failed: Android screencap failed",
          !ok,
        );
        if (!ok) process.exit(1);
        return;
      }
      emit(asJson, { ok: false, error: "No booted iOS Simulator or Android Emulator found." }, "Error: No booted iOS Simulator or Android Emulator found.", true);
      process.exit(1);
    }
    emit(asJson, { ok: false, error: `Unknown sim subcommand: ${sub}. Expected list|boot|open|screenshot.` }, `Error: Unknown sim subcommand: ${sub}. Expected list|boot|open|screenshot.`, true);
    process.exit(1);
  }

  emit(asJson, { ok: false, error: `Unknown command: ${cmd}. Run \`stoa guide\` for usage.` }, `Error: Unknown command: ${cmd}. Run \`stoa guide\` for usage.`, true);
  process.exit(1);
}

if (import.meta.main) {
  void main();
}
