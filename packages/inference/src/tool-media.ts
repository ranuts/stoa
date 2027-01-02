/**
 * Pure sentinel codec for passing screenshot / image data URLs alongside text
 * through string-typed tool execution boundaries without leaking megabytes of
 * base64 into persisted thread transcripts or raw text prompts.
 */

function makeProcessMediaNonce(): string {
  try {
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      const bytes = new Uint8Array(8);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // fallback below
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const TOOL_MEDIA_MARKER = `\n\u001eSTOA_TOOL_IMAGES_${makeProcessMediaNonce()}:`;
const SAFE_DATA_IMAGE_PREFIX_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i;
const MAX_SINGLE_TOOL_IMAGE_CHARS = 4 * 1024 * 1024;
const MAX_TOOL_IMAGES_PER_RESULT = 2;

export interface DecodedToolMedia {
  text: string;
  images: string[];
}

/**
 * Only explicitly media-capable tools (local simulators and MCP external tools)
 * are allowed to attach images through tool results. Plain text/shell/web tools
 * must never be decoded for in-band images.
 */
export function isMediaCapableTool(toolName: string): boolean {
  return toolName.startsWith("sim__") || toolName.includes("__");
}

export function isValidToolImageDataUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    url.length > 32 &&
    url.length <= MAX_SINGLE_TOOL_IMAGE_CHARS &&
    SAFE_DATA_IMAGE_PREFIX_RE.test(url.slice(0, 48))
  );
}

/** Attaches up to 2 validated `data:image/...;base64,...` URLs to a tool output string. */
export function encodeToolMediaResult(text: string, images: readonly string[]): string {
  const clean = images.filter(isValidToolImageDataUrl).slice(0, MAX_TOOL_IMAGES_PER_RESULT);
  if (clean.length === 0) return text;
  return `${text}${TOOL_MEDIA_MARKER}${JSON.stringify(clean)}`;
}

/** Splits a tool output string into its human-readable text and any attached image data URLs. */
export function decodeToolMediaResult(raw: string): DecodedToolMedia {
  const idx = raw.lastIndexOf(TOOL_MEDIA_MARKER);
  if (idx < 0) return { text: raw, images: [] };
  const text = raw.slice(0, idx);
  const payload = raw.slice(idx + TOOL_MEDIA_MARKER.length);
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (Array.isArray(parsed)) {
      const images = parsed.filter(isValidToolImageDataUrl).slice(0, MAX_TOOL_IMAGES_PER_RESULT);
      return { text, images };
    }
  } catch {
    // Malformed payload: drop safely and keep the readable text
  }
  return { text, images: [] };
}

/** Removes any embedded tool image payload so persisted transcripts stay lightweight. */
export function stripToolMediaMarker(raw: string): string {
  const idx = raw.lastIndexOf(TOOL_MEDIA_MARKER);
  return idx < 0 ? raw : raw.slice(0, idx);
}
