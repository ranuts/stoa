import { setColorScheme } from "nsh";
import mapleMonoFamily from "../assets/fonts/maple-mono.woff2";

export type ThemePreference = "system" | "light" | "dark";

/**
 * Returns the NSH-registered Maple Mono font family (bundled automatically via
 * static WOFF2 import before the first frame).
 */
export function getMonoFontFamily(): string | undefined {
  return mapleMonoFamily || undefined;
}

export function applyThemePreference(pref: ThemePreference): void {
  try {
    setColorScheme(pref);
  } catch {
    // Headless test runner fallback
  }
}

export function nextThemePreference(cur: ThemePreference): ThemePreference {
  if (cur === "system") return "light";
  if (cur === "light") return "dark";
  return "system";
}

export function themeLabel(pref: ThemePreference): string {
  if (pref === "light") return "Light";
  if (pref === "dark") return "Dark";
  return "Auto";
}
