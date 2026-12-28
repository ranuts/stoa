const BLACK_FRAME_MAX_CH = 10;
const BLACK_FRAME_MAX_AVG = 1.5;

/**
 * Classifies a downsampled 24-bit BGR or 32-bit BGRA BMP buffer as a solid-black
 * capture (asleep/locked macOS display or missing Screen Recording permission).
 * Uses AND semantics so dark fullscreen terminals with sparse bright text are never blocked.
 */
export function isBlackBmpBytes(bmp: Uint8Array): boolean {
  if (bmp.byteLength < 70) return false;
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  const offset = view.getUint32(10, true);
  const width = Math.abs(view.getInt32(18, true));
  const height = Math.abs(view.getInt32(22, true));
  const bpp = view.getUint16(28, true);
  if (offset >= bmp.byteLength || width <= 0 || height <= 0 || (bpp !== 24 && bpp !== 32)) {
    return false;
  }
  const bytesPerPixel = bpp / 8;
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  let maxCh = 0;
  let sum = 0;
  let count = 0;
  for (let row = 0; row < height; row++) {
    const rowStart = offset + row * rowStride;
    if (rowStart + width * bytesPerPixel > bmp.byteLength) break;
    for (let col = 0; col < width; col++) {
      const px = rowStart + col * bytesPerPixel;
      const b = bmp[px] ?? 0;
      const g = bmp[px + 1] ?? 0;
      const r = bmp[px + 2] ?? 0;
      if (b > maxCh) maxCh = b;
      if (g > maxCh) maxCh = g;
      if (r > maxCh) maxCh = r;
      sum += b + g + r;
      count += 3;
    }
  }
  if (count === 0) return false;
  const avg = sum / count;
  return maxCh < BLACK_FRAME_MAX_CH && avg < BLACK_FRAME_MAX_AVG;
}
