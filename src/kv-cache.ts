import { restoreKvSlot, saveKvSlot } from "./client";

export interface KvSlotIo {
  save: (baseUrl: string, filename: string) => Promise<boolean>;
  restore: (baseUrl: string, filename: string) => Promise<boolean>;
}

const DEFAULT_IO: KvSlotIo = {
  save: saveKvSlot,
  restore: restoreKvSlot,
};

/**
 * Generates a safe, deterministic llama-server KV slot filename for a session ID.
 */
export function slotFilenameForSession(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "default";
  return `stoa-sess-${safe}.bin`;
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

  getCachedSessionIds(): string[] {
    return [...this.lruOrder];
  }

  private touch(sessionId: string): void {
    const idx = this.lruOrder.indexOf(sessionId);
    if (idx >= 0) this.lruOrder.splice(idx, 1);
    this.lruOrder.push(sessionId);
    while (this.lruOrder.length > this.maxSlots) {
      this.lruOrder.shift();
    }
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
          this.touch(opts.fromSessionId);
          saved = true;
        }
      }
      if (this.hasSlot(opts.toSessionId)) {
        const ok = await this.io
          .restore(opts.baseUrl, slotFilenameForSession(opts.toSessionId))
          .catch(() => false);
        if (ok) {
          this.touch(opts.toSessionId);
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
