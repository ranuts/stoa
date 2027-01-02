import * as fs from "fs/promises";
import { run } from "process";
import { buildHardwareProfile, type HardwareProfile } from "@stoa/inference/fit-math";
import { detectPlatform } from "../platform";

export * from "@stoa/inference/fit-math";

/**
 * Reads physical system memory on macOS (sysctl) or Linux (/proc/meminfo).
 * Falls back gracefully to a 16 GB baseline on Windows/mobile/headless tests.
 */
export async function detectHardwareProfile(): Promise<HardwareProfile> {
  const platform = detectPlatform();

  if (platform === "macos") {
    try {
      const out = await run("/usr/sbin/sysctl", ["-n", "hw.memsize"], { timeoutMs: 2000 });
      const bytes = Number(out.stdout.trim());
      if (Number.isFinite(bytes) && bytes > 0) {
        return buildHardwareProfile(Math.round(bytes / (1024 * 1024 * 1024)), true);
      }
    } catch {
      // Fallback below
    }
  } else if (platform === "linux") {
    try {
      let meminfo = "";
      try {
        meminfo = await fs.readFile("/proc/meminfo", "utf8");
      } catch {
        const res = await run("/usr/bin/env", ["cat", "/proc/meminfo"], { timeoutMs: 2000 }).catch(() => null);
        meminfo = res?.code === 0 ? res.stdout : "";
      }
      const match = meminfo.match(/MemTotal:\s+(\d+)\s+kB/);
      if (match) {
        const kb = Number(match[1]);
        if (Number.isFinite(kb) && kb > 0) {
          return buildHardwareProfile(Math.round(kb / (1024 * 1024)), true);
        }
      }
    } catch {
      // Fallback below
    }
  }

  return buildHardwareProfile(16, false);
}
