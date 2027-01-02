/**
 * Zero-dependency Web Crypto AES-256-GCM End-to-End Encryption (E2EE)
 * for Stoa Desktop <-> Mobile communication, over the relay and over LAN.
 *
 * The 256-bit `e2eeKey` is generated on Desktop, persisted in Keychain, and
 * shared with Mobile only during pairing. The Relay server never receives this
 * key and blindly forwards `{ type: "e2ee", kind, iv, ct }` ciphertext envelopes.
 *
 * `kind` and `delta` stay readable for the relay but are authenticated, so it cannot
 * relabel an envelope or send a phone's own command back to it as desktop state.
 */

export interface E2eeEnvelope {
  type: "e2ee";
  iv: string;
  ct: string;
  kind: E2eeKind;
  delta?: boolean;
}

export type E2eeKind = "state" | "screen_frame" | "command" | "ack";

function envelopeAad(kind: E2eeKind, delta: boolean): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(`stoa-e2ee-v2|${kind}|${delta ? "1" : "0"}`));
}

type SubtleCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
const keyCache = new Map<string, SubtleCryptoKey>();

interface NativeBase64Bytes {
  toBase64?: () => string;
}
interface NativeBase64Ctor {
  fromBase64?: (b64: string) => Uint8Array;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as unknown as NativeBase64Bytes;
  if (typeof native.toBase64 === "function") return native.toBase64();
  const CHUNK = 0x2000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length))));
  }
  return btoa(parts.join(""));
}

/** Lowercase hex SHA-256 digest via Web Crypto (runtime-agnostic across NSH, Bun, Workers, browsers). */
export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function base64ToBytes(b64: string): Uint8Array {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const padded = norm + pad;
  const ctor = Uint8Array as unknown as NativeBase64Ctor;
  if (typeof ctor.fromBase64 === "function") return ctor.fromBase64(padded);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function generateE2eeKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function importAesKey(keyB64Url: string): Promise<SubtleCryptoKey> {
  const cached = keyCache.get(keyB64Url);
  if (cached) return cached;
  const raw = base64ToBytes(keyB64Url);
  if (raw.byteLength !== 32) {
    throw new Error("Invalid E2EE key length (expected 32 bytes)");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  if (keyCache.size > 32) keyCache.clear();
  keyCache.set(keyB64Url, key);
  return key;
}

export async function encryptE2eeJson(
  payload: Record<string, unknown>,
  keyB64Url: string,
  kind: E2eeKind,
  delta = false,
): Promise<E2eeEnvelope> {
  const key = await importAesKey(keyB64Url);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plain = new TextEncoder().encode(JSON.stringify({ ...payload, _ts: Date.now() }));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: envelopeAad(kind, delta) },
    key,
    plain,
  );
  return {
    type: "e2ee",
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
    kind,
    ...(delta ? { delta: true } : {}),
  };
}

export async function decryptE2eeJson<T>(
  envelope: { iv?: string; ct?: string; delta?: boolean },
  keyB64Url: string,
  kind: E2eeKind,
  opts?: { allowStale?: boolean },
): Promise<T | null> {
  if (!envelope?.iv || !envelope?.ct || !keyB64Url) return null;
  try {
    const key = await importAesKey(keyB64Url);
    const iv = base64ToBytes(envelope.iv);
    const ct = base64ToBytes(envelope.ct);
    const toBuf = (bytes: Uint8Array): ArrayBuffer =>
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toBuf(iv),
        additionalData: envelopeAad(kind, envelope.delta === true),
      },
      key,
      toBuf(ct),
    );
    const text = new TextDecoder().decode(plainBuf);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (
      !opts?.allowStale &&
      (typeof parsed?._ts !== "number" || Math.abs(Date.now() - parsed._ts) > 180_000)
    ) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}
