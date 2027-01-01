import * as fs from "fs/promises";
import { Clipboard, Picker } from "nsh";
import { Camera } from "nsh-extra";
import type { ImageAttachment } from "./types";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  return native ? native.call(bytes) : encodeBase64(bytes);
}

/** For runtimes without `Uint8Array.prototype.toBase64`. */
export function encodeBase64(bytes: Uint8Array): string {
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

/** What the gateway accepts with one prompt of a phone. */
export const MAX_REMOTE_IMAGES = 4;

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

export type CameraPhotoResult =
  | { status: "ok"; image: ImageAttachment }
  | { status: "cancelled" }
  | { status: "denied" }
  | { status: "unavailable" };

export async function takeCameraPhoto(): Promise<CameraPhotoResult> {
  try {
    const avail = await Camera.available().catch(() => false);
    if (!avail) return { status: "unavailable" };
    const photo = await Camera.takePhoto({ maxDimension: 1280, quality: 0.85 });
    if (!photo) return { status: "cancelled" };
    const buf = await photo.file.arrayBuffer();
    const mime = photo.file.type || "image/jpeg";
    return {
      status: "ok",
      image: {
        id: nextImgId(),
        name: photo.file.name || "camera.jpg",
        mimeType: mime,
        dataUrl: makeDataUrl(new Uint8Array(buf), mime),
      },
    };
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "EACCES" || code === "ERR_ACCESS_DENIED") {
      return { status: "denied" };
    }
    if (code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
      return { status: "unavailable" };
    }
    return { status: "cancelled" };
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

const IMAGE_EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function isImageFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return Object.keys(IMAGE_EXT_MIME).some((ext) => lower.endsWith(ext));
}

export async function loadImageFromPath(filePath: string): Promise<ImageAttachment | null> {
  const lower = filePath.toLowerCase();
  const ext = Object.keys(IMAGE_EXT_MIME).find((e) => lower.endsWith(e));
  if (!ext) return null;
  try {
    const bytes = await fs.readFile(filePath);
    if (bytes.byteLength === 0 || bytes.byteLength > 12 * 1024 * 1024) return null;
    const mime = IMAGE_EXT_MIME[ext];
    const name = filePath.split(/[/\\]/).pop() ?? `image${ext}`;
    return {
      id: nextImgId(),
      name,
      mimeType: mime,
      dataUrl: makeDataUrl(bytes, mime),
    };
  } catch {
    return null;
  }
}
