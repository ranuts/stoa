import type { ViewStyle } from "nsh";
import { detectPlatform, type StoaPlatform } from "../../platform";

/**
 * Apple Liquid Glass (macOS 26/27+ / iOS 26+ / Android 13+) with automatic
 * frosted-blur fallback on earlier OSes and non-glass platforms.
 *
 * IMPORTANT: `glassEffect` renders BEHIND a view's `backgroundColor`. Avoid
 * painting heavy `/85`+ opaque backgrounds on top of glass views on macOS —
 * keep them transparent or lightly tinted so Apple's specular refraction and
 * edge highlights stay clearly visible.
 */
export const GLASS_CHROME_STYLE: ViewStyle = {
  glassEffect: "regular",
  backdropFilter: "blur(24px)",
};

/** Elevated Liquid Glass material for floating popovers, menus, and sheets. */
export const GLASS_POPOVER_STYLE: ViewStyle = {
  glassEffect: "regular",
  backdropFilter: "blur(28px)",
};

/** Interactive Liquid Glass pill (swells & highlights on press on macOS 27 / iOS 26 / Android 13+). */
export const GLASS_PILL_STYLE: ViewStyle = {
  glassEffect: "regular interactive",
  backdropFilter: "blur(20px)",
};

/** Clearer Liquid Glass variant for subtle top-bar chrome and status controls. */
export const GLASS_CLEAR_STYLE: ViewStyle = {
  glassEffect: "clear",
  backdropFilter: "blur(18px)",
};

/** Native `nsh 0.12.0` physics spring curve for snappy macOS-like transitions. */
export const SPRING_TRANSITION_STYLE: ViewStyle = {
  transitionProperty: "all",
  transitionTimingFunction: "spring(360, 32)",
};

/**
 * Outer desktop window shell background.
 * On macOS, `bg-transparent` lets `<Window backdrop="sidebar">` native
 * vibrancy / Liquid Glass shine through at full clarity with zero milky wash.
 */
export function desktopShellClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") return "bg-transparent";
  if (platform === "windows") return "bg-sidebar/55";
  return "bg-sidebar";
}

/**
 * Surface fill paired with `GLASS_POPOVER_STYLE`: light tint on macOS so
 * Liquid Glass refraction shows clearly while text maintains WCAG contrast;
 * solid fallback on other platforms.
 */
export function glassPopoverSurfaceClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "rounded-2xl bg-popover/50 border border-white/45 dark:border-white/15 shadow-2xl overflow-hidden";
  }
  return "rounded-2xl bg-popover/95 border border-border/85 shadow-xl overflow-hidden";
}

/**
 * Surface fill paired with `GLASS_PILL_STYLE` / `GLASS_CHROME_STYLE` on
 * floating controls and top-bar glass clusters.
 */
export function glassClusterClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "bg-background/20 border border-white/45 dark:border-white/15 shadow-xs";
  }
  return "bg-card/85 border border-border/75 shadow-xs";
}

/** Floating elevated reading canvas card (crisp solid-feel paper framed by glass). */
export function glassCanvasCardClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "rounded-2xl bg-background/95 dark:bg-background/92 border border-white/60 dark:border-white/10 shadow-sm overflow-hidden";
  }
  return "rounded-2xl bg-background border border-border/80 shadow-xs overflow-hidden";
}

/** Floating elevated side dock card (Files / Changes / Preview / Terminal / Simulator). */
export function glassDockCardClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "rounded-2xl bg-card/95 dark:bg-card/92 border border-white/60 dark:border-white/10 shadow-sm overflow-hidden";
  }
  return "rounded-2xl bg-card border border-border/80 shadow-xs overflow-hidden";
}
