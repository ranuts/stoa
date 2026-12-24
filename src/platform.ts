import process from "process";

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
