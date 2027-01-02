import {
  parseLsofListeningPorts,
  parseNetstatListeningPorts,
  parseSsListeningPorts,
  type LocalDevPort,
} from "@stoa/core/dev-ports";
import { run } from "process";
import { detectPlatform } from "./platform";

export type { LocalDevPort };

/**
 * Discovers active local development servers by reading the OS TCP LISTEN table
 * (`lsof` / `ss` / `netstat`) without sending HTTP probes to unknown ports.
 * Routes through `/usr/bin/env` (Unix) and `cmd.exe` (Windows) so packaged NSH
 * builds work even on runtimes with older `nsh.json` allowlists via OTA.
 */
export async function listLocalDevPorts(opts?: { includeSystem?: boolean }): Promise<LocalDevPort[]> {
  const plat = detectPlatform();
  if (plat === "ios" || plat === "android") return [];

  if (plat === "windows") {
    const res = await run("cmd.exe", ["/c", "netstat.exe", "-ano", "-p", "TCP"], {
      timeoutMs: 3000,
    }).catch(() => null);
    if (!res || res.code !== 0) return [];
    return parseNetstatListeningPorts(res.stdout, opts);
  }

  const lsof =
    (await run("/usr/bin/env", ["/usr/sbin/lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
      timeoutMs: 3000,
    }).catch(() => null)) ??
    (await run("/usr/bin/env", ["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
      timeoutMs: 3000,
    }).catch(() => null));
  if (lsof && lsof.code === 0 && lsof.stdout.trim()) {
    return parseLsofListeningPorts(lsof.stdout, opts);
  }

  if (plat === "linux") {
    const ss = await run("/usr/bin/env", ["ss", "-tlnpH"], { timeoutMs: 3000 }).catch(() => null);
    if (ss && ss.code === 0 && ss.stdout.trim()) {
      return parseSsListeningPorts(ss.stdout, opts);
    }
  }
  return [];
}
