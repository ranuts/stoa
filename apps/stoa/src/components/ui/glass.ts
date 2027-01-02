import type { ViewStyle } from "nsh";
import type { StoaPlatform } from "../../platform";

/**
 * Apple Liquid Glass (macOS 26+ / iOS 26+ / Android 13+) with automatic
 * frosted-blur fallback on earlier OSes and non-glass platforms.
 */
export const GLASS_CHROME_STYLE: ViewStyle = {
  glassEffect: "regular",
  backdropFilter: "blur(20px)",
};

/** Elevated Liquid Glass material for floating popovers, menus, and sheets. */
export const GLASS_POPOVER_STYLE: ViewStyle = {
  glassEffect: "regular",
  backdropFilter: "blur(24px)",
};

/** Interactive Liquid Glass pill (swells on press on supported OSes). */
export const GLASS_PILL_STYLE: ViewStyle = {
  glassEffect: "regular interactive",
  backdropFilter: "blur(16px)",
};

/**
 * Translucent outer desktop window canvas that lets `<Window backdrop="sidebar">`
 * native vibrancy / Liquid Glass shine through on macOS & Windows 11 while
 * preserving WCAG contrast and falling back cleanly on Linux/headless.
 */
export function desktopShellClass(platform: StoaPlatform): string {
  if (platform === "macos") return "bg-sidebar/45";
  if (platform === "windows") return "bg-sidebar/80";
  return "bg-sidebar";
}
