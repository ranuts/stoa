import { restoreKvSlot, saveKvSlot } from "./client";

export interface KvSlotIo {
  save: (baseUrl: string, filename: string) => Promise<boolean>;
  restore: (baseUrl: string, filename: string) => Promise<boolean>;
  /** Deletes a snapshot that is no longer of use; there may be none. */
  remove?: (filename: string) => Promise<void>;
}

const DEFAULT_IO: KvSlotIo = {
  save: saveKvSlot,
  restore: restoreKvSlot,
};

export const SESSION_SLOT_PREFIX = "stoa-sess-";

/**
 * Generates a safe, deterministic llama-server KV slot filename for a session ID.
 */
export function slotFilenameForSession(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "default";
  return `${SESSION_SLOT_PREFIX}${safe}.bin`;
}

/**
 * Per-Session LRU KV Slot manager (default max 3 warm slots).
 * Saves the outgoing session's KV state to SSD when switching between active
 * local-model conversations and restores the incoming session's slot if cached,
 * cutting multi-thread local TTFT from seconds to milliseconds.
 */
export class SessionKvSlotManager {
  private readonly maxSlots: number;
  private readonly io: KvSlotIo;
  private readonly lruOrder: string[] = [];
  private inFlight: Promise<void> = Promise.resolve();

  constructor(maxSlots = 3, io: KvSlotIo = DEFAULT_IO) {
    this.maxSlots = Math.max(1, maxSlots);
    this.io = io;
  }

  hasSlot(sessionId: string): boolean {
    return this.lruOrder.includes(sessionId);
  }

  private drop(sessionId: string): Promise<void> {
    const idx = this.lruOrder.indexOf(sessionId);
    if (idx >= 0) this.lruOrder.splice(idx, 1);
    return this.io.remove?.(slotFilenameForSession(sessionId)).catch(() => undefined) ?? Promise.resolve();
  }

  private async touch(sessionId: string): Promise<void> {
    const idx = this.lruOrder.indexOf(sessionId);
    if (idx >= 0) this.lruOrder.splice(idx, 1);
    this.lruOrder.push(sessionId);
    while (this.lruOrder.length > this.maxSlots) await this.drop(this.lruOrder[0]);
  }

  /**
   * Deletes what is kept of a session that is gone for good: at once, as the app may be about to
   * quit, and again after a save that is still under way.
   */
  async forget(sessionId: string): Promise<void> {
    await Promise.all([this.drop(sessionId), this.inFlight.then(() => this.drop(sessionId))]);
  }

  /**
   * Serializes KV save/restore transitions so rapid sidebar clicks never race
   * against llama-server's single slot 0 endpoint.
   */
  switchSession(opts: {
    baseUrl: string;
    fromSessionId: string | null;
    fromHasMessages: boolean;
    toSessionId: string;
  }): Promise<{ saved: boolean; restored: boolean }> {
    const run = async (): Promise<{ saved: boolean; restored: boolean }> => {
      let saved = false;
      let restored = false;
      if (
        opts.fromSessionId &&
        opts.fromSessionId !== opts.toSessionId &&
        opts.fromHasMessages
      ) {
        const ok = await this.io
          .save(opts.baseUrl, slotFilenameForSession(opts.fromSessionId))
          .catch(() => false);
        if (ok) {
          await this.touch(opts.fromSessionId);
          saved = true;
        }
      }
      if (this.hasSlot(opts.toSessionId)) {
        const ok = await this.io
          .restore(opts.baseUrl, slotFilenameForSession(opts.toSessionId))
          .catch(() => false);
        if (ok) {
          await this.touch(opts.toSessionId);
          restored = true;
        }
      }
      return { saved, restored };
    };

    const next = this.inFlight.then(run, run);
    this.inFlight = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  clear(): void {
    this.lruOrder.length = 0;
  }
}
