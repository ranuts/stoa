/**
 * Parses a gateway desktop state version token (`<epoch>-<monotonicCount>`).
 * Returns null for empty or unrecognized formats.
 */
export function parseStateVersion(version: string | undefined): { epoch: string; rev: number } | null {
  if (!version) return null;
  const trimmed = version.trim();
  const dashAt = trimmed.lastIndexOf("-");
  if (dashAt <= 0 || dashAt >= trimmed.length - 1) return null;
  const epoch = trimmed.slice(0, dashAt);
  const revStr = trimmed.slice(dashAt + 1);
  if (!/^\d+$/.test(revStr)) return null;
  const rev = Number(revStr);
  if (!Number.isSafeInteger(rev) || rev < 0) return null;
  return { epoch, rev };
}

/**
 * Monotonic state-version guard (Kiteline epoch + revision contract):
 * - Always accepts when `current` is absent or `incoming` cannot be parsed (backward compatibility).
 * - Accepts when `epoch` changes (gateway restarted with a fresh counter).
 * - Within the same `epoch`, only accepts strictly newer revisions (`incoming.rev > current.rev`)
 *   so delayed LAN/Relay responses never roll back newer UI state.
 */
export function isNewerStateVersion(
  incoming: string | undefined,
  current: string | undefined,
): boolean {
  if (!current) return true;
  if (!incoming) return true;
  const next = parseStateVersion(incoming);
  const prev = parseStateVersion(current);
  if (!next || !prev) return true;
  if (next.epoch !== prev.epoch) return true;
  return next.rev > prev.rev;
}
