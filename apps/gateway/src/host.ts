import process from "node:process";
import readline from "node:readline";
import type { GatewayConfig, GatewayMessage } from "@stoa/core/protocol";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const shutdownCleanups = new Set<() => void>();
/** Runs `cleanup` when this process is told to end; the returned function takes that back. */
export function onShutdown(cleanup: () => void): () => void {
  shutdownCleanups.add(cleanup);
  return () => void shutdownCleanups.delete(cleanup);
}

// The desktop app closing stdin ends this process, so no gateway or caffeinate stays behind
const cleanExit = () => {
  for (const cleanup of shutdownCleanups) {
    try {
      cleanup();
    } catch {
      // The others still have to run
    }
  }
  process.exit(0);
};
rl.on("close", cleanExit);
process.on("SIGTERM", cleanExit);
process.on("SIGINT", cleanExit);

let receive: ((msg: GatewayMessage) => void) | null = null;
const early: GatewayMessage[] = [];

/** Hands over every message after the config, including those that came while this process was starting. */
export function onHostMessage(handler: (msg: GatewayMessage) => void): void {
  receive = handler;
  for (const msg of early.splice(0)) handler(msg);
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export const config = await new Promise<GatewayConfig>((resolve) => {
  let isConfigured = false;
  rl.on("line", (line) => {
    const msg = parseLine(line);
    if (!msg || typeof msg !== "object") return;
    if (!isConfigured) {
      isConfigured = true;
      resolve(msg as GatewayConfig);
    } else if (receive) receive(msg as GatewayMessage);
    else early.push(msg as GatewayMessage);
  });
});

/** One JSON line on stdout, read by src/gateway.ts. */
export function tellHost(event: Record<string, unknown>): void {
  console.log(JSON.stringify(event));
}
