import { sha256Hex } from "@stoa/core/protocol";
import { generateE2eeKey } from "./e2ee";
import { readSecret, saveCloudApiKeySecure, type SecretRead } from "./keychain";

export { sha256Hex };

/** Everything that identifies this desktop to its phones and its relay room. Replaced only as a whole. */
export interface CompanionSecrets {
  companionToken: string;
  e2eeKey: string;
  relayRoomId: string;
  /** Proves to the relay that this is the desktop. Never part of a pairing link. */
  desktopSecret: string;
}

export interface SecretStore {
  read: (account: string) => Promise<SecretRead>;
  save: (value: string, account: string) => Promise<boolean>;
}

const ACCOUNT = "gateway-credentials";
const SAVE_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 400;

const keychain: SecretStore = { read: readSecret, save: saveCloudApiKeySecure };

export class SecretReadError extends Error {
  constructor(detail: string) {
    super(
      `The saved phone pairing could not be read, so nothing was changed. Unlock the system keychain and try again. (${detail})`,
    );
    this.name = "SecretReadError";
  }
}

export function randomHex(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const isToken = (v: string) => /^[A-Za-z0-9_-]{16,}$/.test(v);
const isE2eeKey = (v: string) => /^[A-Za-z0-9_-]{32,}$/.test(v);
const isRoomId = (v: string) => /^d1-[0-9a-f]{32}$/.test(v);

/** Dots separate the parts: none of them can contain one, and no shell or keychain tool treats it specially. */
function encode(s: CompanionSecrets): string {
  return ["v1", s.companionToken, s.e2eeKey, s.relayRoomId, s.desktopSecret].join(".");
}

function decode(raw: string): CompanionSecrets | null {
  const [version, companionToken = "", e2eeKey = "", relayRoomId = "", desktopSecret = ""] = raw.split(".");
  if (version !== "v1" || !isToken(companionToken) || !isE2eeKey(e2eeKey)) return null;
  if (!isRoomId(relayRoomId) || !isToken(desktopSecret)) return null;
  return { companionToken, e2eeKey, relayRoomId, desktopSecret };
}

async function generate(): Promise<CompanionSecrets> {
  const desktopSecret = randomHex(24);
  return {
    companionToken: randomHex(24),
    e2eeKey: generateE2eeKey(),
    // The relay lets only the holder of the secret that the room is named after be its desktop
    relayRoomId: "d1-" + (await sha256Hex(desktopSecret)).slice(0, 32),
    desktopSecret,
  };
}

/** Null when nothing usable was saved. A store that does not answer is asked twice, then reported. */
async function readSaved(store: SecretStore): Promise<CompanionSecrets | null> {
  let read = await store.read(ACCOUNT);
  if (read.status === "failed") {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    read = await store.read(ACCOUNT);
  }
  if (read.status === "failed") throw new SecretReadError(read.error);
  return read.status === "found" ? decode(read.value.trim()) : null;
}

/** A missing secret tool may never report back, and the gateway must start regardless. */
async function saveInTime(store: SecretStore, value: string): Promise<boolean> {
  return Promise.race([
    store.save(value, ACCOUNT).catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), SAVE_TIMEOUT_MS)),
  ]);
}

let lastSecrets: (CompanionSecrets & { saved: boolean }) | null = null;

/** The credentials in use or saved, or null when there are none. Never creates any. */
export async function savedCompanionSecrets(store = keychain): Promise<CompanionSecrets | null> {
  return lastSecrets ?? readSaved(store);
}

/**
 * Loads the credentials, creating them on first use or when `forceRotate` replaces them.
 * Rejects with `SecretReadError` rather than replace credentials it could not read.
 */
export async function loadOrCreateCompanionSecrets(
  forceRotate = false,
  store = keychain,
): Promise<
  CompanionSecrets & {
    /** False when new credentials could not be stored, so the next launch would load the old ones. */
    saved: boolean;
  }
> {
  if (!forceRotate && lastSecrets) return lastSecrets;
  const existing = forceRotate ? null : await readSaved(store);
  const secrets = existing ?? (await generate());
  const saved = existing !== null || (await saveInTime(store, encode(secrets)));
  if (forceRotate && !saved) {
    // Fail-closed: clear the old keychain slot so revoked credentials cannot resurrect on next launch
    await saveInTime(store, "");
  }
  lastSecrets = { ...secrets, saved };
  return lastSecrets;
}

/** For tests: forgets what this process already loaded. */
export function forgetCompanionSecrets(): void {
  lastSecrets = null;
}
