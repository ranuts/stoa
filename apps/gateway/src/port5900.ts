export interface Port5900Listener {
  proto: string;
  localAddr: string;
  pid: number;
}

/**
 * Parses `/usr/sbin/netstat -anv -p tcp` output for LISTEN sockets bound to port 5900
 * on addresses reachable via loopback (`*`, `127.0.0.1`, `0.0.0.0`, `::`, `::1`).
 * Kept in a pure module so unit tests never pull in `host.ts`'s top-level stdin await.
 */
export function parseMacPort5900Listeners(netstatOut: string): Port5900Listener[] {
  const listeners: Port5900Listener[] = [];
  for (const line of netstatOut.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("tcp")) continue;
    const cols = trimmed.split(/\s+/);
    // Proto Recv-Q Send-Q LocalAddress ForeignAddress State rxbytes txbytes rhiwat shiwat process:pid ...
    if (cols.length < 6) continue;
    const proto = cols[0];
    const localAddr = cols[3];
    const state = cols[5];
    if (state !== "LISTEN" || !localAddr.endsWith(".5900")) continue;
    const host = localAddr.slice(0, -".5900".length);
    if (host !== "*" && host !== "127.0.0.1" && host !== "0.0.0.0" && host !== "::1" && host !== "::") continue;
    // Process names on macOS may contain spaces and colons (e.g. "a:1 b:42424"), whereas trailing
    // netstat columns (state/options/gencnt/flags) are numeric/hex and never contain `:`.
    // Scan from column 10 to end and keep the LAST `:<digits>` token; fail closed (`pid = -1`) if none.
    let pid = -1;
    for (let i = 10; i < cols.length; i++) {
      const m = /:(\d+)$/.exec(cols[i]);
      if (m) {
        const parsed = Number.parseInt(m[1], 10);
        pid = Number.isInteger(parsed) && parsed > 0 ? parsed : -1;
      }
    }
    // Fail closed: retain unparseable port-5900 LISTEN lines with pid = -1 so owner verification rejects them.
    listeners.push({ proto, localAddr, pid });
  }
  return listeners;
}
