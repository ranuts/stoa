import os from "node:os";

const VIRTUAL = ["utun", "tun", "tap", "bridge", "docker", "veth", "vmnet", "llw", "awdl"];

function detectLanIpv4(): string {
  const candidates: Array<{ addr: string; score: number }> = [];
  for (const [iface, list] of Object.entries(os.networkInterfaces())) {
    const lower = iface.toLowerCase();
    const isVirtual = VIRTUAL.some((prefix) => lower.startsWith(prefix));
    const isPrimaryPhysical =
      lower === "en0" ||
      lower === "en1" ||
      lower.startsWith("wlan") ||
      lower.startsWith("eth") ||
      lower.includes("wi-fi") ||
      lower.includes("ethernet");
    for (const item of list ?? []) {
      if (item.family !== "IPv4" || item.internal) continue;
      const addr = item.address;
      // Skip link-local (169.254.*) and Clash/Surge fake-IP TUN ranges (198.18.*)
      if (addr.startsWith("169.254.") || addr.startsWith("198.18.") || addr.startsWith("198.19.")) continue;
      const isPrivateLan =
        addr.startsWith("192.168.") || addr.startsWith("10.") || /^172\.(1[6-9]|2\d|3[01])\./.test(addr);
      candidates.push({
        addr,
        score: (isPrivateLan ? 100 : 0) + (isPrimaryPhysical ? 50 : 0) - (isVirtual ? 80 : 0),
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.addr ?? "";
}

const CHECK_INTERVAL_MS = 30_000;

let lanIp = detectLanIpv4();
export const getLanIp = () => lanIp;
/** Joining another Wi-Fi changes the address while the gateway runs. */
export function watchLanIp(onChange: () => void): void {
  setInterval(() => {
    const now = detectLanIpv4();
    if (now === lanIp) return;
    lanIp = now;
    onChange();
  }, CHECK_INTERVAL_MS).unref();
}

export const hostName = os.hostname().trim().replace(/\.local$/, "");
