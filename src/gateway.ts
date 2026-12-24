import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, spawn } from "process";
import { isDesktopPlatform } from "./platform";

export const DEFAULT_GATEWAY_PORT = 11435;
export const DEFAULT_GATEWAY_URL = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`;

let gatewayChild: ChildProcess | null = null;

export function isGatewayRunning(): boolean {
  return gatewayChild !== null;
}

export function stopLocalGateway(): void {
  if (gatewayChild) {
    try {
      gatewayChild.kill();
    } catch {
      // ignore
    }
    gatewayChild = null;
  }
}

export interface GatewayOptions {
  port?: number;
  localUpstream: string;
  cloudUpstream?: string;
  cloudApiKey?: string;
  cloudModel?: string;
  onExit?: () => void;
}

async function resolveNodeBinary(): Promise<string> {
  const candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  for (const c of candidates) {
    if (await fs.exists(c).catch(() => false)) return c;
  }
  return "node";
}

async function resolveGatewayScript(): Promise<string> {
  const home = os.homedir();
  const candidates = [
    "scripts/stoa-gateway.mjs",
    `${home}/Desktop/stoa/scripts/stoa-gateway.mjs`,
    ...(process.dataDir ? [`${process.dataDir}/stoa-gateway.mjs`] : []),
  ];
  for (const p of candidates) {
    if (await fs.exists(p).catch(() => false)) return p;
  }
  return "scripts/stoa-gateway.mjs";
}

/**
 * Starts the local OpenAI-compatible AI Gateway (default :11435) so Cursor,
 * VS Code, Zed, or Claude Code can share Stoa's local/cloud routing.
 */
export async function startLocalGateway(opts: GatewayOptions): Promise<string> {
  if (!isDesktopPlatform()) {
    throw new Error("Local AI Gateway is only available on desktop.");
  }
  stopLocalGateway();

  const port = opts.port ?? DEFAULT_GATEWAY_PORT;
  const scriptPath = await resolveGatewayScript();
  const nodeBin = await resolveNodeBinary();

  const child = spawn(
    "/usr/bin/env",
    [
      `STOA_GATEWAY_PORT=${port}`,
      `STOA_LOCAL_UPSTREAM=${opts.localUpstream}`,
      `STOA_CLOUD_UPSTREAM=${opts.cloudUpstream ?? ""}`,
      `STOA_CLOUD_KEY=${opts.cloudApiKey ?? ""}`,
      `STOA_CLOUD_MODEL=${opts.cloudModel ?? "gpt-4o-mini"}`,
      nodeBin,
      scriptPath,
    ],
    { lines: true },
  );
  gatewayChild = child;

  child.on("exit", () => {
    if (gatewayChild === child) gatewayChild = null;
    opts.onExit?.();
  });

  const healthUrl = `http://127.0.0.1:${port}/health`;
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch(healthUrl);
      if (res.ok) return `http://127.0.0.1:${port}/v1`;
    } catch {
      // wait for listen
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Stoa Gateway did not respond on :${port}`);
}
