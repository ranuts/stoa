import type { E2eeEnvelope, E2eeKind } from "./e2ee";

export const WS_PROTOCOL = "stoa.v2";
/** `d1-<first 32 hex digits of the SHA-256 of the desktop secret>` */
export const ROOM_ID_PATTERN = /^d1-[0-9a-f]{32}$/;

const VALID_KINDS = new Set<E2eeKind>(["state", "screen_frame", "command", "ack"]);

/** Validates and normalizes an untrusted JSON object into an `E2eeEnvelope`. */
export function toE2eeEnvelope(value: unknown): (E2eeEnvelope & { delta?: true }) | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.type !== "e2ee" || typeof v.iv !== "string" || typeof v.ct !== "string") return null;
  if (typeof v.kind !== "string" || !VALID_KINDS.has(v.kind as E2eeKind)) return null;
  return {
    type: "e2ee",
    kind: v.kind as E2eeKind,
    iv: v.iv,
    ct: v.ct,
    ...(v.delta === true ? { delta: true as const } : {}),
  };
}
