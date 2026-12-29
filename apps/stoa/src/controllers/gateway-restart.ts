/** A gateway that ends soon after its start will probably end again, so each try waits longer. */
const RESTART_DELAYS_MS = [1_000, 5_000, 30_000, 120_000];
/** After running this long an end counts as the first one again. */
const STABLE_MS = 10 * 60_000;

export interface GatewayRestartHooks {
  /** Starts the gateway with the token its clients already have. Rejects if that fails. */
  start: (authToken: string | undefined) => Promise<unknown>;
  onGiveUp: (reason: string) => void;
}

/** Brings the gateway back when its process ends by itself, so that phones do not stay cut off. */
export function createGatewayRestarter(
  { start, onGiveUp }: GatewayRestartHooks,
  delaysMs: readonly number[] = RESTART_DELAYS_MS,
) {
  let tries = 0;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let plannedToken: string | undefined;

  const tryLater = (authToken: string | undefined, reason: string) => {
    if (tries >= delaysMs.length) {
      tries = 0;
      onGiveUp(reason);
      return;
    }
    const attempt = setTimeout(() => {
      if (timer !== attempt) return;
      start(authToken).catch((err) => {
        // A start or stop by the user since then decides instead
        if (timer !== attempt) return;
        tryLater(authToken, err instanceof Error ? err.message : String(err));
      });
    }, delaysMs[tries++]);
    timer = attempt;
    plannedToken = authToken;
  };

  return {
    /** What the user does replaces the planned start; returns the token its clients already have. */
    cancel(): string | undefined {
      if (timer) clearTimeout(timer);
      timer = null;
      tries = 0;
      // Kept until a start works, as the user's own may fail as well
      return plannedToken;
    },
    started(now = Date.now()) {
      startedAt = now;
      plannedToken = undefined;
    },
    ended(authToken: string | undefined, now = Date.now()) {
      if (now - startedAt > STABLE_MS) tries = 0;
      tryLater(authToken, "");
    },
  };
}
