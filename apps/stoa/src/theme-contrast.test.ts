import { expect, test } from "nsh/test";
import config from "../nsh.json";

const MIN_TEXT = 4.5;
const SURFACES = ["background", "card", "secondary", "popover", "sidebar", "muted"] as const;

type Rgb = number[];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const over = (top: Rgb, below: Rgb, alpha: number): Rgb => top.map((v, i) => v * alpha + below[i] * (1 - alpha));
function luminance(color: Rgb): number {
  const [r, g, b] = color.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const { light, dark } = config.theme.cssVars;
for (const [name, theme] of Object.entries({ light, dark })) {
  test(`text can be read in the ${name} theme`, () => {
    const tooFaint: string[] = [];
    const check = (what: string, text: Rgb, ground: Rgb) => {
      const ratio = contrast(text, ground);
      if (ratio < MIN_TEXT) tooFaint.push(`${what}: ${ratio.toFixed(2)}`);
    };
    for (const fill of ["primary", "accent", "destructive"] as const) {
      check(`text on ${fill}`, rgb(theme[`${fill}-foreground`]), rgb(theme[fill]));
    }
    for (const surface of SURFACES) {
      for (const text of ["foreground", "muted-foreground", "accent", "destructive"] as const) {
        check(`${text} on ${surface}`, rgb(theme[text]), rgb(theme[surface]));
      }
      // Tinted buttons and badges show blue text in the light theme only
      const tint = over(rgb(theme.accent), rgb(theme[surface]), 0.15);
      check(`text on tinted ${surface}`, rgb(name === "light" ? theme.accent : theme.foreground), tint);
    }
    expect(tooFaint).toEqual([]);
  });
}
