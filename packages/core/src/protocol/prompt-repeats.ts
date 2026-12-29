const REPEAT_WINDOW_MS = 30 * 60_000;
const MAX_REMEMBERED_PROMPTS = 200;

/**
 * Remembers prompts by the id their phone gave them: it sends one again, with the same id, when
 * the answer to the first got lost. Both the gateway and the desktop app keep one, as either can
 * restart in between.
 */
export function createPromptMemory(now: () => number = Date.now) {
  const seen = new Map<string, number>();
  return {
    has(requestId: string): boolean {
      const oldest = now() - REPEAT_WINDOW_MS;
      for (const [id, at] of seen) {
        if (at < oldest || seen.size > MAX_REMEMBERED_PROMPTS) seen.delete(id);
      }
      return seen.has(requestId);
    },
    add(requestId: string): void {
      seen.set(requestId, now());
    },
  };
}
