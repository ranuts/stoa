import { describe, expect, test } from "nsh/test";
import { generateQrMatrix, renderQrSvgDataUrl } from "./qr";

describe("Zero-dependency QR Code generator", () => {
  test("generates valid finder patterns and auto-scales version for long pairing URLs", () => {
    const shortQr = generateQrMatrix("stoa://pair?url=http://192.168.1.5:11435&token=abc");
    expect(shortQr.size).toBeGreaterThanOrEqual(29);
    // Top-left 7x7 finder outer border must be dark
    expect(shortQr.modules[0]).toBe(1);
    expect(shortQr.modules[6]).toBe(1);
    // Center 3x3 of finder must be dark
    expect(shortQr.modules[3 * shortQr.size + 3]).toBe(1);
    // White ring inside finder at (1, 1)
    expect(shortQr.modules[1 * shortQr.size + 1]).toBe(0);

    const longPair =
      "stoa://pair?url=https%3A%2F%2Fstoa-relay.example.com%2Froom%2Froom1234567890abcdef%3Fkey%3D4K3b7w9hVfF49jbgSq4obknxIR3DPpkk&token=0123456789abcdef0123456789abcdef0123456789abcdef&name=MacBook-Pro";
    const longQr = generateQrMatrix(longPair);
    expect(longQr.version).toBeGreaterThanOrEqual(7);
    expect(longQr.size).toBe(17 + longQr.version * 4);
  });

  test("renders crisp vector SVG data URL with quiet zone", () => {
    const dataUrl = renderQrSvgDataUrl("stoa://pair?url=http://127.0.0.1:11435&token=tok_12345");
    expect(dataUrl.startsWith("data:image/svg+xml;utf8,")).toBe(true);
    expect(dataUrl.includes("viewBox")).toBe(true);
    expect(dataUrl.includes("shape-rendering")).toBe(true);
  });
});
