import { run } from "process";
import { detectPlatform } from "./platform";

/** How long nobody has used the keyboard or the mouse; null where that cannot be told. */
export async function idleMs(): Promise<number | null> {
  if (detectPlatform() !== "macos") return null;
  const args = ["-r", "-c", "IOHIDSystem", "-d", "1", "-k", "HIDIdleTime"];
  const res = await run("/usr/sbin/ioreg", args, { timeoutMs: 3000 }).catch(() => null);
  const nanoseconds = /"HIDIdleTime" = (\d+)/.exec(res?.stdout ?? "")?.[1];
  return nanoseconds ? Number(nanoseconds) / 1e6 : null;
}
