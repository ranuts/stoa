import type { ViewStyle } from "nsh";
import { titleBar, type TitleBarArea, type WindowRef } from "nsh/desktop";
import { detectPlatform, isDesktopPlatform, type StoaPlatform } from "../../platform";

/**
 * Apple Liquid Glass (macOS 26/27+ / iOS 26+ / Android 13+) with automatic
 * frosted-blur fallback on earlier OSes and non-glass platforms.
 *
 * IMPORTANT: `glassEffect` renders BEHIND a view's `backgroundColor`. Avoid
 * painting heavy `/85`+ opaque backgrounds on top of glass views on glass-capable
 * platforms — keep them transparent or lightly tinted so Apple's specular
 * refraction and edge highlights stay clearly visible.
 */
/** True on platforms that natively render Apple/Android Liquid Glass. */
export function isGlassPlatform(platform: StoaPlatform = detectPlatform()): boolean {
  return platform === "macos" || platform === "ios" || platform === "android";
}

function glassStyle(style: ViewStyle, fallback: ViewStyle = {}): ViewStyle {
  return isGlassPlatform() ? style : fallback;
}

export const GLASS_CHROME_STYLE: ViewStyle = glassStyle(
  { glassEffect: "regular", backdropFilter: "blur(24px)" },
  { backdropFilter: "blur(16px)" },
);

/** Elevated Liquid Glass material for floating popovers, menus, and sheets. */
export const GLASS_POPOVER_STYLE: ViewStyle = glassStyle(
  { glassEffect: "regular", backdropFilter: "blur(28px)" },
  { backdropFilter: "blur(18px)" },
);

/** Interactive Liquid Glass pill (swells & highlights on press on macOS 27 / iOS 26 / Android 13+). */
export const GLASS_PILL_STYLE: ViewStyle = glassStyle(
  { glassEffect: "regular interactive", backdropFilter: "blur(20px)" },
  { backdropFilter: "blur(14px)" },
);

/** Clearer Liquid Glass variant for subtle top-bar chrome and status controls. */
export const GLASS_CLEAR_STYLE: ViewStyle = glassStyle(
  { glassEffect: "clear", backdropFilter: "blur(18px)" },
  { backdropFilter: "blur(12px)" },
);

/** Native `nsh 0.12.0` physics spring curve for snappy macOS-like transitions. */
export const SPRING_TRANSITION_STYLE: ViewStyle = {
  transitionProperty: "all",
  transitionTimingFunction: "spring(360, 32)",
};

/** iOS UIBlurEffect material fallbacks paired with Liquid Glass on iOS < 26. */
export const GLASS_MOBILE_BAR_IOS = { backdropMaterial: "regular" as const };
export const GLASS_MOBILE_SHEET_IOS = { backdropMaterial: "thick" as const };

/**
 * Reactive hidden-titlebar insets (`left` for macOS traffic lights / left GTK,
 * `right` for Windows Min/Max/Close / right GTK; collapses to 0 in macOS Full Screen).
 */
export function titleBarInsets(win?: WindowRef | null): TitleBarArea {
  if (!isDesktopPlatform()) return { height: 0, left: 0, right: 0 };
  try {
    const area = win ? win.titleBar() : titleBar();
    if (area.height > 0 || area.left > 0 || area.right > 0) return area;
  } catch {
    // Headless test runner without active native window
  }
  const plat = detectPlatform();
  return {
    height: 44,
    left: plat === "macos" ? 78 : 0,
    right: plat === "windows" ? 138 : plat === "linux" ? 96 : 0,
  };
}

/**
 * Outer desktop window shell background.
 * On macOS, `bg-transparent` lets `<Window backdrop="sidebar">` native
 * Apple Liquid Glass vibrancy shine through at full clarity with zero milky wash.
 */
export function desktopShellClass(platform: StoaPlatform = detectPlatform()): string {
  return platform === "macos" ? "bg-transparent" : "bg-sidebar";
}

/**
 * Surface fill paired with `GLASS_POPOVER_STYLE`: light tint on glass platforms
 * so Liquid Glass refraction shows clearly while text maintains WCAG contrast;
 * solid fallback on other platforms.
 */
export function glassPopoverSurfaceClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "rounded-2xl bg-popover/50 border border-white/45 dark:border-white/15 shadow-2xl overflow-hidden";
  }
  if (platform === "ios" || platform === "android") {
    return "rounded-2xl bg-popover/72 dark:bg-popover/78 border border-white/45 dark:border-white/15 shadow-xl overflow-hidden";
  }
  return "rounded-2xl bg-popover/95 border border-border/85 shadow-xl overflow-hidden";
}

/**
 * Surface fill paired with `GLASS_PILL_STYLE` / `GLASS_CHROME_STYLE` on
 * floating controls and top-bar interactive Liquid Glass clusters.
 */
export function glassClusterClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "bg-background/30 dark:bg-white/10 border border-white/55 dark:border-white/15 shadow-xs";
  }
  if (platform === "ios" || platform === "android") {
    return "bg-background/55 dark:bg-card/60 border border-white/55 dark:border-white/15 shadow-sm";
  }
  return "bg-background/80 border border-border/80";
}

/** Translucent Liquid Glass active row highlight on macOS; crisp Ranui muted fill elsewhere. */
export function glassActiveRowClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "bg-background/45 dark:bg-white/12 border border-white/55 dark:border-white/15 shadow-xs";
  }
  return "bg-muted border border-transparent";
}

/**
 * Primary desktop reading canvas: on macOS, ONE elevated Ranui Graphite sheet floating cleanly
 * over the translucent Liquid Glass frame (zero nested cards inside); flush Hairline Pro elsewhere.
 */
export function glassCanvasCardClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "rounded-2xl bg-background border border-border/85 dark:border-white/12 shadow-md overflow-hidden";
  }
  return "bg-background border-t border-border overflow-hidden";
}

/** Right-hand desktop inspector dock matching `glassCanvasCardClass`. */
export function glassDockCardClass(platform: StoaPlatform = detectPlatform()): string {
  if (platform === "macos") {
    return "rounded-2xl bg-background border border-border/85 dark:border-white/12 shadow-md overflow-hidden";
  }
  return "bg-background border-t border-l border-border overflow-hidden";
}

/** Mobile floating Liquid Glass capsule for TopBar buttons and scroll FABs. */
export function glassMobilePillClass(): string {
  return "bg-background/55 dark:bg-card/60 border border-white/55 dark:border-white/15 shadow-sm";
}

/** Mobile floating Liquid Glass Composer shell. */
export function glassMobileComposerClass(): string {
  return "rounded-3xl bg-card/75 dark:bg-card/80 border border-white/55 dark:border-white/15 shadow-md px-1.5 py-1.5";
}

/** Mobile Liquid Glass BottomSheet surface (lighter fill so specular refraction stays visible). */
export function glassMobileSheetClass(): string {
  return "w-full rounded-t-3xl bg-card/68 dark:bg-card/74 border-t border-white/50 dark:border-white/12 shadow-2xl px-3 pt-2.5 flex-col gap-2";
}
