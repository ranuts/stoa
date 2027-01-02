import { execFile } from "node:child_process";
import {
  parseLsofListeningPorts,
  parseNetstatListeningPorts,
  parseSsListeningPorts,
  type LocalDevPort,
} from "@stoa/core/dev-ports";

export type { LocalDevPort };

function runExec(cmd: string, args: string[], timeoutMs = 2500): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 512 * 1024 }, (err, stdout) => {
      if (err) resolve(null);
      else resolve(String(stdout ?? ""));
    });
  });
}

/**
 * Zero-probe OS socket snapshot for the Local Gateway (`GET /v1/dev-ports` and
 * `GET /stoa/v1/dev-ports`). Never opens HTTP connections to discovered ports.
 */
export async function discoverGatewayDevPorts(): Promise<LocalDevPort[]> {
  if (process.platform === "win32") {
    const [tcp4, tcp6] = await Promise.all([
      runExec("netstat.exe", ["-ano", "-p", "TCP"]),
      runExec("netstat.exe", ["-ano", "-p", "TCPv6"]),
    ]);
    const combined = [tcp4 ?? "", tcp6 ?? ""].join("\n");
    return combined.trim() ? parseNetstatListeningPorts(combined) : [];
  }
  const lsof =
    (await runExec("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"])) ??
    (await runExec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]));
  if (lsof) return parseLsofListeningPorts(lsof);
  if (process.platform === "linux") {
    const ss = await runExec("ss", ["-tlnpH"]);
    if (ss) return parseSsListeningPorts(ss);
  }
  return [];
}
