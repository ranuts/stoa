/**
 * Pure OS socket-listing parsers for zero-probe local dev server discovery
 * (inspired by Kiteline's `ports.list`: reads OS TCP LISTEN snapshots without
 * sending HTTP probes to unknown local ports).
 */

export interface LocalDevPort {
  port: number;
  pid: number;
  process: string;
  /** `"loopback"` (`127.0.0.1` / `::1`) or `"wildcard"` (`*` / `0.0.0.0` / `::`). */
  scope: "loopback" | "wildcard";
  /** Local loopback preview URL (always `http://127.0.0.1:<port>`). */
  url: string;
}

/** Internal/system/desktop-daemon ports excluded from default dev-server suggestions. */
const EXCLUDED_PORTS = new Set([22, 53, 88, 445, 631, 5000, 5037, 5900, 7000, 8080, 9222, 11435]);
const EXCLUDED_PROCS = new Set([
  "controlce",
  "rapportd",
  "sharingd",
  "airplayxp",
  "mdnsresponder",
  "launchd",
  "systemd-r",
  "cupsd",
  "sshd",
  "llama-server",
  "whisper-server",
  "adb",
  "wechat",
  "qq",
  "feishu",
  "lark",
  "slack",
  "spotify",
  "clash-verge",
  "cloudflared",
  "google chrome",
  "chrome",
  "gemini",
  "agy",
]);

function isExcluded(port: number, proc: string): boolean {
  // Exclude privileged (<1024) and IANA dynamic/ephemeral RPC ports (>=49152)
  if (port < 1024 || port >= 49152) return true;
  if (EXCLUDED_PORTS.has(port)) return true;
  const lower = proc.toLowerCase();
  return EXCLUDED_PROCS.has(lower);
}

function classifyBindHost(host: string): { scope: "loopback" | "wildcard"; ipv6Only: boolean } | null {
  const h = host.replace(/^\[|\]$/g, "").trim().toLowerCase();
  if (h === "127.0.0.1" || h === "localhost") return { scope: "loopback", ipv6Only: false };
  if (h === "::1") return { scope: "loopback", ipv6Only: true };
  if (h === "*" || h === "0.0.0.0") return { scope: "wildcard", ipv6Only: false };
  if (h === "::") return { scope: "wildcard", ipv6Only: true };
  return null;
}

function previewUrlFor(port: number, ipv6Only: boolean): string {
  return ipv6Only ? `http://[::1]:${port}` : `http://127.0.0.1:${port}`;
}

interface InternalDevPort extends LocalDevPort {
  _ipv6Only?: boolean;
}

function dedupeAndSort(entries: InternalDevPort[], maxItems: number): LocalDevPort[] {
  const byPort = new Map<number, InternalDevPort>();
  for (const item of entries) {
    const existing = byPort.get(item.port);
    if (!existing) {
      byPort.set(item.port, item);
      continue;
    }
    const ipv6Only = Boolean(existing._ipv6Only && item._ipv6Only);
    const scope =
      existing.scope === "wildcard" || item.scope === "wildcard" ? "wildcard" : "loopback";
    byPort.set(item.port, {
      port: item.port,
      pid: existing.pid || item.pid,
      process: existing.process !== "server" ? existing.process : item.process,
      scope,
      url: previewUrlFor(item.port, ipv6Only),
      _ipv6Only: ipv6Only,
    });
  }
  return [...byPort.values()]
    .sort((a, b) => a.port - b.port)
    .slice(0, maxItems)
    .map(({ _ipv6Only: _, ...clean }) => clean);
}

/**
 * Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcn` output (macOS & Linux).
 * Fields emitted by `lsof -F pcn`: `p<pid>`, `c<command>`, `n<host>:<port>`.
 */
export function parseLsofListeningPorts(
  stdout: string,
  opts?: { includeSystem?: boolean; maxItems?: number },
): LocalDevPort[] {
  const out: InternalDevPort[] = [];
  let curPid = 0;
  let curProc = "";
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const tag = rawLine[0];
    const val = rawLine.slice(1);
    if (tag === "p") {
      curPid = Number(val) || 0;
      curProc = "";
    } else if (tag === "c") {
      curProc = val.trim();
    } else if (tag === "n") {
      const colonAt = val.lastIndexOf(":");
      if (colonAt <= 0) continue;
      const host = val.slice(0, colonAt);
      const port = Number(val.slice(colonAt + 1));
      if (!Number.isInteger(port) || port <= 0) continue;
      const bind = classifyBindHost(host);
      if (!bind) continue;
      if (!opts?.includeSystem && isExcluded(port, curProc)) continue;
      out.push({
        port,
        pid: curPid,
        process: curProc || "server",
        scope: bind.scope,
        url: previewUrlFor(port, bind.ipv6Only),
        _ipv6Only: bind.ipv6Only,
      });
    }
  }
  return dedupeAndSort(out, opts?.maxItems ?? 24);
}

/**
 * Parses Linux `ss -tlnpH` output as a fallback when `lsof` is unavailable.
 */
export function parseSsListeningPorts(
  stdout: string,
  opts?: { includeSystem?: boolean; maxItems?: number },
): LocalDevPort[] {
  const out: InternalDevPort[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    const localAddr = cols[3] ?? "";
    const colonAt = localAddr.lastIndexOf(":");
    if (colonAt <= 0) continue;
    const host = localAddr.slice(0, colonAt);
    const port = Number(localAddr.slice(colonAt + 1));
    if (!Number.isInteger(port) || port <= 0) continue;
    const bind = classifyBindHost(host);
    if (!bind) continue;
    const procMatch = /users:\(\("([^"]+)",pid=(\d+)/.exec(line);
    const proc = procMatch?.[1] ?? "server";
    const pid = Number(procMatch?.[2] ?? 0) || 0;
    if (!opts?.includeSystem && isExcluded(port, proc)) continue;
    out.push({
      port,
      pid,
      process: proc,
      scope: bind.scope,
      url: previewUrlFor(port, bind.ipv6Only),
      _ipv6Only: bind.ipv6Only,
    });
  }
  return dedupeAndSort(out, opts?.maxItems ?? 24);
}

/**
 * Parses Windows `netstat -ano` (`-p TCP` and/or `-p TCPv6`) listening lines.
 * Supports both English `"LISTENING"` and localized Windows states when foreign address is `0.0.0.0:0` or `[::]:0`.
 */
export function parseNetstatListeningPorts(
  stdout: string,
  opts?: { includeSystem?: boolean; maxItems?: number },
): LocalDevPort[] {
  const out: InternalDevPort[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("TCP")) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 5) continue;
    const foreignAddr = cols[2] ?? "";
    const stateCol = cols[3] ?? "";
    const isListen =
      stateCol === "LISTENING" ||
      ((foreignAddr === "0.0.0.0:0" || foreignAddr === "[::]:0") && !/^(ESTABLISHED|TIME_WAIT|CLOSE_WAIT|FIN_WAIT|SYN_|LAST_ACK)/i.test(stateCol));
    if (!isListen) continue;
    const localAddr = cols[1] ?? "";
    const colonAt = localAddr.lastIndexOf(":");
    if (colonAt <= 0) continue;
    const host = localAddr.slice(0, colonAt);
    const port = Number(localAddr.slice(colonAt + 1));
    const pid = Number(cols[4]) || 0;
    if (!Number.isInteger(port) || port <= 0) continue;
    const bind = classifyBindHost(host);
    if (!bind) continue;
    if (!opts?.includeSystem && isExcluded(port, "tcp")) continue;
    out.push({
      port,
      pid,
      process: `pid:${pid}`,
      scope: bind.scope,
      url: previewUrlFor(port, bind.ipv6Only),
      _ipv6Only: bind.ipv6Only,
    });
  }
  return dedupeAndSort(out, opts?.maxItems ?? 24);
}
