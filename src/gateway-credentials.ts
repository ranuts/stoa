import { generateE2eeKey } from "./e2ee";
import { readSecret, saveCloudApiKeySecure, type SecretRead } from "./keychain";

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
/** Three separate entries, used until the desktop secret was added. */
const OLD_ACCOUNTS = {
  companionToken: "gateway-companion-token",
  e2eeKey: "gateway-e2ee-key",
  relayRoomId: "gateway-relay-room-id",
} as const;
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

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const isToken = (v: string) => /^[A-Za-z0-9_-]{16,}$/.test(v);
const isE2eeKey = (v: string) => /^[A-Za-z0-9_-]{32,}$/.test(v);
const isRoomId = (v: string) => /^[A-Za-z0-9_-]{8,64}$/.test(v);

/** Dots separate the parts: none of them can contain one, and no shell or keychain tool treats it specially. */
function encode(s: CompanionSecrets, supersedes: string): string {
  return ["v1", s.companionToken, s.e2eeKey, s.relayRoomId, s.desktopSecret, supersedes].join(".");
}

/** `supersedes` names the old entries this one replaced. Others found later were written by an older app since. */
function decode(raw: string): { secrets: CompanionSecrets; supersedes: string } | null {
  const [version, companionToken = "", e2eeKey = "", relayRoomId = "", desktopSecret = "", supersedes = ""] =
    raw.split(".");
  if (version !== "v1" || !isToken(companionToken) || !isE2eeKey(e2eeKey)) return null;
  if (!isRoomId(relayRoomId) || !isToken(desktopSecret)) return null;
  return { secrets: { companionToken, e2eeKey, relayRoomId, desktopSecret }, supersedes };
}

/** The relay lets only the holder of the secret that such a room is named after be its desktop. */
const OWNED_ROOM_PREFIX = "d1-";

async function generate(): Promise<CompanionSecrets> {
  const desktopSecret = randomHex(24);
  return {
    companionToken: randomHex(24),
    e2eeKey: generateE2eeKey(),
    relayRoomId: OWNED_ROOM_PREFIX + (await sha256Hex(desktopSecret)).slice(0, 32),
    desktopSecret,
  };
}

/** The value, or "" when it was never saved. A store that does not answer is asked twice, then reported. */
async function readOrThrow(store: SecretStore, account: string): Promise<string> {
  let read = await store.read(account);
  if (read.status === "failed") {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    read = await store.read(account);
  }
  if (read.status === "failed") throw new SecretReadError(read.error);
  return read.status === "found" ? read.value.trim() : "";
}

const tokenMark = async (token: string) => (token ? (await sha256Hex(token)).slice(0, 16) : "");

/** Instead of a mark when the old entries could not be read: they may be revoked ones, so never use them again. */
const ANY_OLD_ENTRIES = "any";

async function oldEntriesMark(store: SecretStore): Promise<string> {
  try {
    return await tokenMark(await readOrThrow(store, OLD_ACCOUNTS.companionToken));
  } catch {
    return ANY_OLD_ENTRIES;
  }
}

async function readSaved(
  store: SecretStore,
): Promise<{ secrets: CompanionSecrets; migratedFrom?: string } | null> {
  const current = decode(await readOrThrow(store, ACCOUNT));
  if (current) {
    if (current.supersedes === ANY_OLD_ENTRIES) return { secrets: current.secrets };
    const mark = await tokenMark(await readOrThrow(store, OLD_ACCOUNTS.companionToken));
    if (!mark || mark === current.supersedes) return { secrets: current.secrets };
    // Otherwise pairing was renewed by an older app after a rollback, and the current entry is what it revoked
  }
  const companionToken = await readOrThrow(store, OLD_ACCOUNTS.companionToken);
  const e2eeKey = await readOrThrow(store, OLD_ACCOUNTS.e2eeKey);
  const relayRoomId = await readOrThrow(store, OLD_ACCOUNTS.relayRoomId);
  // Half a pairing opens nothing. A missing room is fine: phones paired before relays never had one.
  if (!isToken(companionToken) || !isE2eeKey(e2eeKey)) {
    return current ? { secrets: current.secrets } : null;
  }
  const fresh = await generate();
  return {
    secrets: {
      ...fresh,
      companionToken,
      e2eeKey,
      relayRoomId: isRoomId(relayRoomId) ? relayRoomId : fresh.relayRoomId,
    },
    migratedFrom: await tokenMark(companionToken),
  };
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
  return lastSecrets ?? (await readSaved(store))?.secrets ?? null;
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
  let secrets = existing?.secrets ?? (await generate());
  let saved = true;
  if (!existing || existing.migratedFrom) {
    const supersedes = existing?.migratedFrom ?? (await oldEntriesMark(store));
    saved = await saveInTime(store, encode(secrets, supersedes));
    // The old entries stay after a migration, for an update that is rolled back, but not after a rotation
    if (forceRotate && saved) {
      await Promise.all(
        Object.values(OLD_ACCOUNTS).map((account) => store.save("", account).catch(() => false)),
      );
    }
  }
  if (existing?.migratedFrom && !saved && !secrets.relayRoomId.startsWith(OWNED_ROOM_PREFIX)) {
    // The relay would keep a secret that the next launch no longer knows, and refuse this desktop
    secrets = { ...secrets, desktopSecret: "" };
  }
  lastSecrets = { ...secrets, saved };
  return lastSecrets;
}

/** For tests: forgets what this process already loaded. */
export function forgetCompanionSecrets(): void {
  lastSecrets = null;
}
