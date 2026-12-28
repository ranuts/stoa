import {
  base64ToBytes,
  bytesToBase64,
  decryptE2eeJson,
  encryptE2eeJson,
  type E2eeEnvelope,
  type E2eeKind,
} from "../../stoa/src/e2ee.ts";
import type { CommandAnswer } from "../../stoa/src/gateway-protocol.ts";
import { stateEpoch } from "./desktop-state.ts";
import { E2EE_KEY } from "./settings.ts";

const WINDOW_MS = 180_000;
const seenCommandIvs = new Map<string, number>();

export function seal(payload: object, kind: E2eeKind, delta = false): Promise<E2eeEnvelope> {
  return encryptE2eeJson({ ...payload, _epoch: stateEpoch }, E2EE_KEY, kind, delta);
}

/** A decrypted phone command. Its fields are what the phone sent, so none of them can be trusted. */
export type PhoneCommand = Record<string, unknown>;
type Opened = { cmd: PhoneCommand; refusal?: undefined } | { cmd?: undefined; refusal: CommandAnswer };
const refused = (refusal: Omit<CommandAnswer, "ok">): Opened => ({ refusal: { ok: false, ...refusal } });

const NOT_ACCEPTED = "Command rejected: not encrypted for this desktop, or already used";

/** Opens a phone command. Each one is good once, for a few minutes, and only for this run of the gateway. */
export async function openCommand(env: Partial<E2eeEnvelope> | null): Promise<Opened> {
  if (typeof env?.iv !== "string" || typeof env.ct !== "string") return refused({ error: NOT_ACCEPTED });
  const cmd = await decryptE2eeJson<PhoneCommand>({ iv: env.iv, ct: env.ct }, E2EE_KEY, "command", { allowStale: true });
  const now = Date.now();
  if (!cmd || typeof cmd !== "object" || typeof cmd._ts !== "number") return refused({ error: NOT_ACCEPTED });
  if (Math.abs(now - cmd._ts) > WINDOW_MS) {
    return refused({ code: "clock", error: "The clocks of the phone and the desktop differ by more than 3 minutes." });
  }
  if (cmd._epoch !== stateEpoch) return refused({ stale: true, error: "The desktop restarted. Try again." });
  for (const [iv, at] of seenCommandIvs) {
    if (now - at > WINDOW_MS * 2) seenCommandIvs.delete(iv);
  }
  // The same bytes can be written as base64 in more than one way
  const iv = bytesToBase64(base64ToBytes(env.iv));
  if (seenCommandIvs.has(iv)) return refused({ error: NOT_ACCEPTED });
  seenCommandIvs.set(iv, now);
  return { cmd };
}
