export interface RepetitionGuardOptions {
  /** Minimum repeating phrase length in characters (default 24). */
  minPatternLen?: number;
  /** Maximum repeating phrase length in characters (default 160). */
  maxPatternLen?: number;
  /** Consecutive exact repeats required to trip the circuit breaker (default 4). */
  repeatsToTrip?: number;
  /** Rolling tail window kept in memory (default 1200 chars). */
  windowChars?: number;
}

export interface RepetitionTripInfo {
  tripped: true;
  patternLen: number;
  sample: string;
}

export interface RepetitionGuard {
  /** Feeds the next streamed text delta; returns trip metadata once a sustained loop is confirmed. */
  push(delta: string): RepetitionTripInfo | null;
  readonly isTripped: boolean;
}

function hasEnoughDistinctContent(s: string): boolean {
  const distinct = new Set<string>();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!/\s/.test(ch)) {
      distinct.add(ch);
      if (distinct.size >= 6) return true;
    }
  }
  return false;
}

/**
 * Lightweight streaming repetition-loop circuit breaker for local / low-bit / looped models.
 * Detects sustained consecutive repeats (e.g. a 24–160 char phrase repeated 4× in a row)
 * while ignoring Markdown separators, indentation, and normal structured code/tables.
 */
export function createRepetitionGuard(opts?: RepetitionGuardOptions): RepetitionGuard {
  const minLen = opts?.minPatternLen ?? 24;
  const maxLen = opts?.maxPatternLen ?? 160;
  const repeats = Math.max(3, opts?.repeatsToTrip ?? 4);
  const windowChars = Math.max(opts?.windowChars ?? 1200, maxLen * repeats + 64);

  let tail = "";
  let tripped = false;

  const checkTail = (): RepetitionTripInfo | null => {
    const n = tail.length;
    if (n < minLen * repeats) return null;
    const upper = Math.min(maxLen, Math.floor(n / repeats));
    const tailLast = tail.charCodeAt(n - 1);
    for (let len = minLen; len <= upper; len++) {
      const start = n - len;
      const tailFirst = tail.charCodeAt(start);
      // Fast charCode pre-filter on first/last code units of every prior block before allocating any slice
      let maybeMatch = true;
      for (let r = 1; r < repeats; r++) {
        const blockStart = n - len * (r + 1);
        if (tail.charCodeAt(blockStart) !== tailFirst || tail.charCodeAt(blockStart + len - 1) !== tailLast) {
          maybeMatch = false;
          break;
        }
      }
      if (!maybeMatch) continue;
      const pattern = tail.slice(start);
      let matched = true;
      for (let r = 1; r < repeats; r++) {
        const blockStart = n - len * (r + 1);
        if (tail.slice(blockStart, blockStart + len) !== pattern) {
          matched = false;
          break;
        }
      }
      if (matched && hasEnoughDistinctContent(pattern)) {
        tripped = true;
        return {
          tripped: true,
          patternLen: len,
          sample: pattern.trim().slice(0, 64),
        };
      }
    }
    return null;
  };

  return {
    push(delta: string): RepetitionTripInfo | null {
      if (tripped || !delta) return null;
      tail += delta;
      if (tail.length > windowChars) {
        tail = tail.slice(tail.length - windowChars);
      }
      return checkTail();
    },
    get isTripped(): boolean {
      return tripped;
    },
  };
}
