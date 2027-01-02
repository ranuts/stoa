import {
  parseLsofListeningPorts,
  parseNetstatListeningPorts,
  parseSsListeningPorts,
  type LocalDevPort,
} from "@stoa/core/dev-ports";
import { run } from "process";
import { detectPlatform } from "./platform";

export type { LocalDevPort };

const DEV_PORTS_TTL_MS = 10_000;
const cache = new Map<string, { at: number; value: LocalDevPort[] }>();
const inflight = new Map<string, Promise<LocalDevPort[]>>();

/**
 * Discovers active local development servers by reading the OS TCP LISTEN table
 * (`lsof` / `ss` / `netstat`) without sending HTTP probes to unknown ports.
 * Uses a shared 10s TTL cache and inflight deduplication so StatusStrip, WorkspacePanel,
 * WebPreviewTab, and Doctor never spam parallel OS subprocesses.
 */
export async function listLocalDevPorts(opts?: {
  includeSystem?: boolean;
  force?: boolean;
}): Promise<LocalDevPort[]> {
  const plat = detectPlatform();
  if (plat === "ios" || plat === "android") return [];

  const cacheKey = opts?.includeSystem ? "all" : "dev";
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (!opts?.force && cached && now - cached.at < DEV_PORTS_TTL_MS) {
    return cached.value;
  }
  if (!opts?.force) {
    const existing = inflight.get(cacheKey);
    if (existing) return existing;
  }

  let task!: Promise<LocalDevPort[]>;
  task = (async (): Promise<LocalDevPort[]> => {
    try {
      let result: LocalDevPort[] = [];
      if (plat === "windows") {
        const [tcp4, tcp6] = await Promise.all([
          run("cmd.exe", ["/c", "netstat.exe", "-ano", "-p", "TCP"], { timeoutMs: 3000 }).catch(() => null),
          run("cmd.exe", ["/c", "netstat.exe", "-ano", "-p", "TCPv6"], { timeoutMs: 3000 }).catch(() => null),
        ]);
        const combined = [
          tcp4 && tcp4.code === 0 ? tcp4.stdout : "",
          tcp6 && tcp6.code === 0 ? tcp6.stdout : "",
        ].join("\n");
        result = combined.trim() ? parseNetstatListeningPorts(combined, opts) : [];
      } else {
        let lsof = await run("/usr/bin/env", ["/usr/sbin/lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
          timeoutMs: 3000,
        }).catch(() => null);
        // On Linux `/usr/sbin/lsof` exits 127 (non-nullish result); explicitly check code === 0 before skipping PATH fallback
        if (!lsof || lsof.code !== 0 || !lsof.stdout.trim()) {
          lsof = await run("/usr/bin/env", ["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
            timeoutMs: 3000,
          }).catch(() => null);
        }
        if (lsof && lsof.code === 0 && lsof.stdout.trim()) {
          result = parseLsofListeningPorts(lsof.stdout, opts);
        } else if (plat === "linux") {
          const ss = await run("/usr/bin/env", ["ss", "-tlnpH"], { timeoutMs: 3000 }).catch(() => null);
          if (ss && ss.code === 0 && ss.stdout.trim()) {
            result = parseSsListeningPorts(ss.stdout, opts);
          }
        }
      }
      cache.set(cacheKey, { at: Date.now(), value: result });
      return result;
    } finally {
      if (inflight.get(cacheKey) === task) {
        inflight.delete(cacheKey);
      }
    }
  })();

  inflight.set(cacheKey, task);
  return task;
}
