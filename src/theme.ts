import { registerFont, setColorScheme } from "nsh";

export type ThemePreference = "system" | "light" | "dark";

let registeredMonoFamily: string | null = null;

/**
 * Registers the bundled Maple Mono WOFF2 font (matching atlas/chaxus.com) for
 * crisp code blocks and tabular inference telemetry.
 */
export async function initTypography(): Promise<string | null> {
  if (registeredMonoFamily) return registeredMonoFamily;
  try {
    const res = await registerFont("asset:/fonts/maple-mono.woff2");
    registeredMonoFamily = res.family;
    return res.family;
  } catch {
    return null;
  }
}

export function getMonoFontFamily(): string | undefined {
  return registeredMonoFamily ?? undefined;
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
