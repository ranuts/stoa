/**
 * Zero-dependency Web Crypto AES-256-GCM End-to-End Encryption (E2EE)
 * for Stoa Desktop <-> Mobile Relay communication.
 *
 * The 256-bit `e2eeKey` is generated on Desktop, persisted in Keychain, and
 * shared with Mobile only during pairing. The Relay server never receives this
 * key and blindly forwards `{ type: "e2ee", iv, ct }` ciphertext envelopes.
 */

export interface E2eeEnvelope {
  type: "e2ee";
  iv: string;
  ct: string;
  kind?: "state" | "screen_frame" | "command";
}

type SubtleCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
const keyCache = new Map<string, SubtleCryptoKey>();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const binary = atob(norm + pad);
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
  payload: unknown,
  keyB64Url: string,
  kind?: E2eeEnvelope["kind"],
): Promise<E2eeEnvelope> {
  const key = await importAesKey(keyB64Url);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plain,
  );
  return {
    type: "e2ee",
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
    ...(kind ? { kind } : {}),
  };
}

export async function decryptE2eeJson<T>(
  envelope: { iv?: string; ct?: string },
  keyB64Url: string,
): Promise<T | null> {
  if (!envelope?.iv || !envelope?.ct || !keyB64Url) return null;
  try {
    const key = await importAesKey(keyB64Url);
    const iv = base64ToBytes(envelope.iv);
    const ct = base64ToBytes(envelope.ct);
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer,
      },
      key,
      ct.buffer.slice(ct.byteOffset, ct.byteOffset + ct.byteLength) as ArrayBuffer,
    );
    const text = new TextDecoder().decode(plainBuf);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
