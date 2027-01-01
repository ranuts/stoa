import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { base64ToBytes } from "@stoa/core/protocol";
import { config, tellHost } from "./host.ts";
import { hostName } from "./net.ts";
import { ALLOW_LAN, COMPANION_TOKEN, E2EE_KEY } from "./settings.ts";
import { HttpError, readJsonObject, safeEqualStr, sendJson } from "./util.ts";

// Desktop side of src/pin-pairing.ts, which explains the scheme and its limits.
let pairPin = config.pairPin;
const attemptsByIp = new Map<string, number[]>();
const openByIp = new Map<string, number[]>();
const MAX_PUB_B64_LEN = 256;
const MAX_OPENS_PER_MIN = 15;
// Across all addresses, for the life of one code
const MAX_ATTEMPTS = 30;
let attempts = 0;
// Across all codes until phone access is turned on again: new codes alone would let somebody guess for months
const MAX_WRONG_PINS = 300;
let wrongPins = 0;
const PIN_LIFETIME_MS = 10 * 60_000;
const SESSION_MS = 60_000;
const MAX_SESSIONS = 60;
const MAX_SESSIONS_PER_IP = 3;

interface PinSession {
  shared: Buffer;
  salt: Uint8Array<ArrayBuffer>;
  ip: string;
  at: number;
}
const sessions = new Map<string, PinSession>();

/** A new code after every use and every ten minutes, so one that was worked out late is worth nothing. */
function renewPairPin(): void {
  pairPin = String(crypto.randomInt(100000, 1000000));
  attempts = 0;
  sessions.clear();
  tellHost({ __stoa_pin: pairPin });
}
if (pairPin) setInterval(renewPairPin, PIN_LIFETIME_MS).unref();

const PIN_AAD = new TextEncoder().encode("stoa-pair-v2");
const { subtle } = globalThis.crypto;

/** Null when too many phones are at it. One address only ever pushes out its own sessions. */
async function openSession(phonePub: Uint8Array<ArrayBuffer>, ip: string) {
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const peer = await subtle.importKey("raw", phonePub, curve, false, []);
  const pair = await subtle.generateKey(curve, false, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const shared = Buffer.from(await subtle.deriveBits({ name: "ECDH", public: peer }, pair.privateKey, 256));
  const salt = new Uint8Array(crypto.createHash("sha256").update(PIN_AAD).update(phonePub).update(pub).digest());
  const id = crypto.randomUUID();
  const now = Date.now();
  for (const [key, s] of sessions) {
    if (now - s.at > SESSION_MS) sessions.delete(key);
  }
  const own = [...sessions].filter(([, s]) => s.ip === ip);
  if (own.length >= MAX_SESSIONS_PER_IP) sessions.delete(own[0][0]);
  if (sessions.size >= MAX_SESSIONS) return null;
  sessions.set(id, { shared, salt, ip, at: now });
  return { id, pub: Buffer.from(pub).toString("base64") };
}

/** The encrypted credentials for a phone that proved it knows the code, else null. A session is good for one try. */
async function redeemSession(id: string, proof: string, secrets: object) {
  const session = sessions.get(id);
  sessions.delete(id);
  if (!session) return null;
  const pin = pairPin;
  const pinKey = await subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const slowPin = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: session.salt, iterations: 600_000 },
    pinKey,
    256,
  );
  const secret = new Uint8Array(Buffer.concat([session.shared, Buffer.from(slowPin)]));
  const root = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const expand = (info: string) =>
    subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: session.salt, info: new TextEncoder().encode(info) },
      root,
      256,
    );
  if (!safeEqualStr(proof, Buffer.from(await expand("proof")).toString("base64"))) return null;
  const key = await subtle.importKey("raw", await expand("secrets"), { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: PIN_AAD },
    key,
    new TextEncoder().encode(JSON.stringify(secrets)),
  );
  // Two phones may have proved the same code at the same time: the first one gets it
  if (pairPin !== pin) return null;
  renewPairPin();
  return { iv: Buffer.from(iv).toString("base64"), ct: Buffer.from(ct).toString("base64") };
}

function sweepStaleRateLimits(map: Map<string, number[]>, now: number): void {
  if (map.size <= 32) return;
  for (const [key, list] of map) {
    const kept = list.filter((ts) => now - ts < 60_000);
    if (kept.length === 0) map.delete(key);
    else map.set(key, kept);
  }
}

export async function handlePairPin(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
  const send = (status: number, body: object) => sendJson(res, status, body, { "Cache-Control": "no-store" });
  if (!ALLOW_LAN || !pairPin || !COMPANION_TOKEN || !E2EE_KEY) {
    sendJson(res, 403, { error: { code: "disabled", message: "PIN pairing is not enabled" } });
    return;
  }
  const now = Date.now();
  sweepStaleRateLimits(attemptsByIp, now);
  sweepStaleRateLimits(openByIp, now);
  if (wrongPins >= MAX_WRONG_PINS) {
    send(403, { error: { code: "locked", message: "6-digit pairing is off after too many wrong codes. Turn phone access off and on, or scan the QR code." } });
    return;
  }
  if (attempts >= MAX_ATTEMPTS) {
    send(403, { error: { code: "locked", message: "This pairing code is locked after too many attempts. A new one appears within 10 minutes; the QR code still works." } });
    return;
  }
  const recentOpensPre = (openByIp.get(ip) ?? []).filter((ts) => now - ts < 60_000);
  const recentAttemptsPre = (attemptsByIp.get(ip) ?? []).filter((ts) => now - ts < 60_000);
  if (recentOpensPre.length >= MAX_OPENS_PER_MIN && recentAttemptsPre.length >= 6) {
    send(429, { error: { message: "Too many PIN attempts. Wait 1 minute." } });
    return;
  }
  let body: Partial<{ pub: string; id: string; proof: string }> | null;
  try {
    body = await readJsonObject<{ pub: string; id: string; proof: string }>(req, 4096);
  } catch (err) {
    if (err instanceof HttpError && err.statusCode === 413) {
      sendJson(
        res,
        413,
        { error: { message: "Request body too large" } },
        { "Cache-Control": "no-store", Connection: "close" },
      );
      return;
    }
    send(400, { error: { message: "Invalid JSON body" } });
    return;
  }
  if (!body) {
    send(400, { error: { message: "Invalid JSON body" } });
    return;
  }
  const afterReadNow = Date.now();
  if (typeof body.pub === "string") {
    if (wrongPins >= MAX_WRONG_PINS) {
      send(403, { error: { code: "locked", message: "6-digit pairing is off after too many wrong codes. Turn phone access off and on, or scan the QR code." } });
      return;
    }
    if (attempts >= MAX_ATTEMPTS) {
      send(403, { error: { code: "locked", message: "This pairing code is locked after too many attempts. A new one appears within 10 minutes; the QR code still works." } });
      return;
    }
    const recentOpens = (openByIp.get(ip) ?? []).filter((ts) => afterReadNow - ts < 60_000);
    if (recentOpens.length >= MAX_OPENS_PER_MIN) {
      send(429, { error: { message: "Too many PIN attempts. Wait 1 minute." } });
      return;
    }
    openByIp.set(ip, [...recentOpens, afterReadNow]);
    if (body.pub.length === 0 || body.pub.length > MAX_PUB_B64_LEN) {
      send(400, { error: { message: "Invalid public key" } });
      return;
    }
    let opened: Awaited<ReturnType<typeof openSession>>;
    try {
      opened = await openSession(new Uint8Array(base64ToBytes(body.pub)), ip);
    } catch {
      send(400, { error: { message: "Invalid public key" } });
      return;
    }
    if (opened) send(200, opened);
    else send(429, { error: { message: "Too many PIN attempts. Wait 1 minute." } });
    return;
  }
  const id = String(body.id || "");
  const session = sessions.get(id);
  if (!session || session.ip !== ip || afterReadNow - session.at > SESSION_MS) {
    // No guess was checked, so it does not use up the code
    send(401, { error: { message: "Invalid 6-digit pairing code" } });
    return;
  }
  const recent = (attemptsByIp.get(ip) ?? []).filter((ts) => afterReadNow - ts < 60_000);
  if (wrongPins >= MAX_WRONG_PINS) {
    send(403, { error: { code: "locked", message: "6-digit pairing is off after too many wrong codes. Turn phone access off and on, or scan the QR code." } });
    return;
  }
  if (attempts >= MAX_ATTEMPTS) {
    send(403, { error: { code: "locked", message: "This pairing code is locked after too many attempts. A new one appears within 10 minutes; the QR code still works." } });
    return;
  }
  if (recent.length >= 6) {
    send(429, { error: { message: "Too many PIN attempts. Wait 1 minute." } });
    return;
  }
  // Counted before the slow check: guesses sent at the same time must not all pass the test above
  attempts += 1;
  attemptsByIp.set(ip, [...recent, afterReadNow]);
  const sealed = await redeemSession(id, String(body.proof || ""), {
    token: COMPANION_TOKEN,
    e2eeKey: E2EE_KEY,
    name: hostName || "Desktop",
  });
  if (!sealed) {
    wrongPins += 1;
    send(401, { error: { message: "Invalid 6-digit pairing code" } });
    return;
  }
  attemptsByIp.delete(ip);
  tellHost({ __stoa_paired: String(req.headers["x-stoa-device-name"] || "").trim().slice(0, 48) || "Stoa Mobile" });
  send(200, sealed);
}
