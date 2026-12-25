import * as fs from "fs/promises";
import { openUrl } from "nsh";
import os from "os";
import process, { spawn } from "process";

export type StoaPlatform = "macos" | "windows" | "linux" | "ios" | "android" | "web";

export function detectPlatform(): StoaPlatform {
  const p = (process.platform || "").toLowerCase();
  if (p === "macos" || p === "windows" || p === "linux" || p === "ios" || p === "android") {
    return p;
  }
  return "web";
}

export function isDesktopPlatform(p: StoaPlatform = detectPlatform()): boolean {
  return p === "macos" || p === "windows" || p === "linux";
}

export function isMobilePlatform(p: StoaPlatform = detectPlatform()): boolean {
  return p === "ios" || p === "android";
}

export function isWebPlatform(p: StoaPlatform = detectPlatform()): boolean {
  return p === "web";
}

export function openDownloadPage(): void {
  if (isWebPlatform()) {
    const loc = (globalThis as { location?: { assign?: (url: string) => void } }).location;
    if (loc && typeof loc.assign === "function") {
      loc.assign("/download");
      return;
    }
  }
  void openUrl("https://stoa.chaxus.com/download").catch(() => undefined);
}

export function quickAskShortcutLabel(p: StoaPlatform = detectPlatform()): string {
  return p === "macos" ? "⌘⇧K" : "Ctrl+⇧K";
}

export function platformDisplayName(p: StoaPlatform = detectPlatform()): string {
  switch (p) {
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    default:
      return "Web";
  }
}

/**
 * Resolves a usable JS/TS runtime binary across macOS, Linux, and Windows.
 * Prefers Bun (`~/.bun/bin/bun`, Homebrew, system PATH) for instant cold-start
 * and falls back to Node.js if Bun is not installed on the host.
 */
export async function resolveJsRuntimeBinary(): Promise<string> {
  const plat = detectPlatform();
  if (plat === "windows") {
    const candidates = [
      `${os.homedir()}\\.bun\\bin\\bun.exe`,
      "C:\\Program Files\\nodejs\\node.exe",
      `${os.homedir()}\\AppData\\Local\\Programs\\nodejs\\node.exe`,
    ];
    for (const c of candidates) {
      try {
        if (await fs.exists(c)) return c;
      } catch {
        // ignore
      }
    }
    return "bun.exe";
  }

async function canExecuteBinary(bin: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const child = spawn(bin, ["--version"], { lines: true });
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve(false);
      }, 1500);
      child.on("exit", (res) => {
        clearTimeout(timer);
        resolve(res.code === 0);
      });
    } catch {
      resolve(false);
    }
  });
}

  const bunCandidates = [
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
    "/usr/bin/bun",
    "bun",
    `${os.homedir()}/.bun/bin/bun`,
  ];
  for (const c of bunCandidates) {
    try {
      if (c.startsWith(os.homedir())) {
        if (await fs.exists(c)) return c;
      } else if (await canExecuteBinary(c)) {
        return c;
      }
    } catch {
      // ignore
    }
  }

  const nodeCandidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  try {
    const nvmDir = `${os.homedir()}/.nvm/versions/node`;
    const versions = await fs.readdir(nvmDir).catch(() => [] as string[]);
    const sorted = versions.sort((a, b) => {
      const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
      const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
      for (let i = 0; i < 3; i++) {
        if ((pb[i] ?? 0) !== (pa[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
      }
      return b.localeCompare(a);
    });
    for (const v of sorted) {
      nodeCandidates.unshift(`${nvmDir}/${v}/bin/node`);
    }
  } catch {
    // ignore
  }
  for (const c of nodeCandidates) {
    try {
      if (await fs.exists(c)) return c;
    } catch {
      // ignore
    }
  }
  return "bun";
}

/** @deprecated Use resolveJsRuntimeBinary() */
export const resolveNodeBinary = resolveJsRuntimeBinary;

/**
 * Opens a URL or local path in the OS default handler (macOS / Windows / Linux).
 */
export function openExternal(target: string): void {
  const clean = target.trim();
  if (!clean) return;
  const plat = detectPlatform();
  try {
    if (plat === "macos") {
      spawn("/usr/bin/open", [clean], { lines: true });
    } else if (plat === "windows") {
      spawn("cmd", ["/c", "start", "", clean], { lines: true });
    } else if (plat === "linux") {
      spawn("xdg-open", [clean], { lines: true });
    }
  } catch {
    // non-fatal
  }
}
