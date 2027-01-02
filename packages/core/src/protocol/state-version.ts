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
 * - Rejects epochs already seen and superseded (`retiredEpochs`), preventing late responses
 *   from an older gateway run from rolling back a newer epoch.
 * - Accepts when `epoch` changes to a non-retired epoch (gateway restarted with a fresh counter).
 * - Within the same `epoch`, only accepts strictly newer revisions (`incoming.rev > current.rev`)
 *   so delayed LAN/Relay responses never roll back newer UI state.
 */
export function isNewerStateVersion(
  incoming: string | undefined,
  current: string | undefined,
  retiredEpochs?: ReadonlySet<string>,
): boolean {
  if (!current) return true;
  if (!incoming) return true;
  const next = parseStateVersion(incoming);
  const prev = parseStateVersion(current);
  if (!next || !prev) return true;
  if (next.epoch !== prev.epoch) {
    return !retiredEpochs?.has(next.epoch);
  }
  return next.rev > prev.rev;
}

/** Records a retired epoch when transitioning to a new gateway epoch (bounded to 16 entries). */
export function recordEpochTransition(
  prevVersion: string | undefined,
  nextVersion: string | undefined,
  retiredEpochs: Set<string>,
): void {
  const prev = parseStateVersion(prevVersion);
  const next = parseStateVersion(nextVersion);
  if (!prev || !next || prev.epoch === next.epoch) return;
  retiredEpochs.add(prev.epoch);
  while (retiredEpochs.size > 16) {
    const oldest = retiredEpochs.values().next().value;
    if (oldest === undefined) break;
    retiredEpochs.delete(oldest);
  }
}
