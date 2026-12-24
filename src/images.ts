import { Clipboard, Picker } from "nsh";
import type { ImageAttachment } from "./types";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : "=";
  }
  return out;
}

export function makeDataUrl(bytes: Uint8Array, mimeType: string): string {
  const cleanMime = mimeType || "image/png";
  return `data:${cleanMime};base64,${bytesToBase64(bytes)}`;
}

let imgSeq = 1;
const nextImgId = () => `img-${Date.now().toString(36)}-${imgSeq++}`;

export async function pickLocalImages(): Promise<ImageAttachment[]> {
  try {
    const picked = await Picker.pickImages({
      multiple: true,
      maxDimension: 1280,
      quality: 0.85,
    });
    const out: ImageAttachment[] = [];
    for (const item of picked) {
      const buf = await item.file.arrayBuffer();
      const mime = item.file.type || "image/jpeg";
      out.push({
        id: nextImgId(),
        name: item.file.name || "image.jpg",
        mimeType: mime,
        dataUrl: makeDataUrl(new Uint8Array(buf), mime),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function pasteClipboardImage(): Promise<ImageAttachment | null> {
  try {
    const clip = await Clipboard.readImage();
    if (!clip) return null;
    const res = await fetch(clip.url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const mime = res.headers.get("content-type") || "image/png";
    return {
      id: nextImgId(),
      name: "clipboard.png",
      mimeType: mime,
      dataUrl: makeDataUrl(new Uint8Array(buf), mime),
    };
  } catch {
    return null;
  }
}
