import { base64ToBytes, bytesToBase64 } from "./e2ee";

/**
 * Pairing with the 6-digit code, phone side. `gateway/src/pin.ts` has the desktop side.
 *
 * Both sides make a one-time P-256 key pair. Every derived key mixes the shared secret with the code,
 * so somebody who only listens learns nothing. This is not a PAKE: somebody who answers in place of
 * the desktop gets one value to test codes against, and a million codes are quickly tried. PBKDF2 and
 * codes that change only make that dearer, so the screen recommends the QR code on other people's networks.
 */
/** OWASP's 2023 minimum for PBKDF2-HMAC-SHA256. */
const PBKDF2_ITERATIONS = 600_000;
const AAD = "stoa-pair-v2";

export type PinPairErrorCode =
  | "host"
  | "code"
  | "wrong"
  | "wait"
  | "locked"
  | "disabled"
  | "unreachable"
  | "untrusted";

export class PinPairError extends Error {
  readonly code: PinPairErrorCode;
  constructor(code: PinPairErrorCode) {
    super(`Pairing failed: ${code}`);
    this.name = "PinPairError";
    this.code = code;
  }
}

export interface PairedSecrets {
  token: string;
  e2eeKey: string;
  name: string;
}

type Bytes = Uint8Array<ArrayBuffer>;
const utf8 = (text: string): Bytes => new Uint8Array(new TextEncoder().encode(text));
const fromBase64 = (text: string): Bytes => new Uint8Array(base64ToBytes(text));

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function deriveKeys(
  privateKey: Awaited<ReturnType<typeof crypto.subtle.importKey>>,
  phonePub: Bytes,
  desktopPub: Bytes,
  pin: string,
): Promise<{ proof: string; secretsKey: Bytes }> {
  const { subtle } = crypto;
  const peer = await subtle.importKey("raw", desktopPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256));
  const salt = new Uint8Array(await subtle.digest("SHA-256", concat(utf8(AAD), phonePub, desktopPub)));
  const pinKey = await subtle.importKey("raw", utf8(pin), "PBKDF2", false, ["deriveBits"]);
  const slowPin = new Uint8Array(
    await subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
      pinKey,
      256,
    ),
  );
  const root = await subtle.importKey("raw", concat(shared, slowPin), "HKDF", false, ["deriveBits"]);
  const expand = async (info: string): Promise<Bytes> =>
    new Uint8Array(
      await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: utf8(info) }, root, 256),
    );
  return { proof: bytesToBase64(await expand("proof")), secretsKey: await expand("secrets") };
}

/** `post` sends one JSON body to the desktop's pairing address and rejects when it cannot be reached. */
export async function pairWithPin(
  post: (body: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>,
  pin: string,
): Promise<PairedSecrets> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const phonePub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));

  const hello = await post({ pub: bytesToBase64(phonePub) });
  if (hello.status === 403) {
    const errCode = (hello.body.error as { code?: unknown } | undefined)?.code;
    throw new PinPairError(errCode === "locked" ? "locked" : "disabled");
  }
  if (hello.status === 429) throw new PinPairError("wait");
  // Whatever answers there is not a Stoa desktop
  if (typeof hello.body.pub !== "string" || typeof hello.body.id !== "string" || !hello.body.id) {
    throw new PinPairError("unreachable");
  }
  let derived: { proof: string; secretsKey: Bytes };
  try {
    derived = await deriveKeys(pair.privateKey, phonePub, fromBase64(hello.body.pub), pin);
  } catch {
    throw new PinPairError("unreachable");
  }
  const { proof, secretsKey } = derived;

  const answer = await post({ id: hello.body.id, proof });
  if (answer.status === 401) throw new PinPairError("wrong");
  if (answer.status === 429) throw new PinPairError("wait");
  if (answer.status === 403) throw new PinPairError("locked");
  try {
    const key = await crypto.subtle.importKey("raw", secretsKey, { name: "AES-GCM" }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(String(answer.body.iv)), additionalData: utf8(AAD) },
      key,
      fromBase64(String(answer.body.ct)),
    );
    const secrets = JSON.parse(new TextDecoder().decode(plain)) as Partial<PairedSecrets>;
    if (secrets.token && secrets.e2eeKey) {
      return { token: secrets.token, e2eeKey: secrets.e2eeKey, name: secrets.name ?? "" };
    }
  } catch {
    // Whoever answered does not know the code
  }
  throw new PinPairError("untrusted");
}
