import { parseContentPart, type ContentBlock, type OpenLists } from "./markdown";

/**
 * Auto-heals incomplete trailing Markdown syntax during active token streaming
 * so users never see raw `**`, `` ` ``, or half-typed `[label](url` flicker
 * before snapping into formatted text.
 */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

export function remendStreamingMarkdown(raw: string): string {
  if (!raw) return raw;

  const fenceCount = countOccurrences(raw, "```");
  if (fenceCount % 2 === 1) {
    return raw;
  }

  let out = raw;
  out = out.replace(/\[([^\]\n]+)\]\([^)\n]*$/, "[$1](https://pending)");

  const lastNewline = out.lastIndexOf("\n");
  const head = lastNewline >= 0 ? out.slice(0, lastNewline + 1) : "";
  let tail = lastNewline >= 0 ? out.slice(lastNewline + 1) : out;

  if (/^\|[\s:|-]*$/.test(tail.trim()) && tail.trim().length > 1) {
    return head.trimEnd();
  }

  const backticks = (tail.match(/`/g) ?? []).length;
  if (backticks % 2 === 1) {
    tail += "`";
  }

  const boldMarkers = (tail.match(/\*\*/g) ?? []).length;
  if (boldMarkers % 2 === 1) {
    if (tail.endsWith("**")) {
      tail = tail.slice(0, -2);
    } else if (tail.endsWith("*")) {
      tail = tail.slice(0, -1) + "**";
    } else {
      tail += "**";
    }
  }

  return head + tail;
}

/**
 * Block-cached streaming Markdown parser: freezes and caches completed blocks
 * above the last `\n\n` boundary (outside code fences) so each streaming commit
 * only re-parses the single open tail block instead of the entire message.
 */
interface ParsedPart {
  blocks: ContentBlock[];
  lists?: OpenLists;
}
interface StreamSlot {
  lastSplitPrefix: string;
  lastPart: ParsedPart | null;
  prefixBlockCache: Map<string, ParsedPart>;
}
const MAX_STREAM_SLOTS = 8;
const MAX_PREFIXES_PER_SLOT = 4;
const streamSlots = new Map<string, StreamSlot>();

function getOrCreateSlot(cacheKey: string): StreamSlot {
  const existing = streamSlots.get(cacheKey);
  if (existing) {
    // Refresh LRU order
    streamSlots.delete(cacheKey);
    streamSlots.set(cacheKey, existing);
    return existing;
  }
  if (streamSlots.size >= MAX_STREAM_SLOTS) {
    const oldest = streamSlots.keys().next().value;
    if (oldest !== undefined) streamSlots.delete(oldest);
  }
  const created: StreamSlot = { lastSplitPrefix: "", lastPart: null, prefixBlockCache: new Map() };
  streamSlots.set(cacheKey, created);
  return created;
}

/** Releases cached streaming prefixes for one stream (by key/message id) or all streams. */
export function clearStreamingBlockCache(cacheKey?: string): void {
  if (!cacheKey) {
    streamSlots.clear();
    return;
  }
  streamSlots.delete(cacheKey);
  const prefix = `${cacheKey}:`;
  for (const key of Array.from(streamSlots.keys())) {
    if (key.startsWith(prefix)) streamSlots.delete(key);
  }
}

const FENCE_LINE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}(?=[^`]*$)|~{3,})/;
/**
 * A line that needs what is above it: it lies within an item, or its number may count up from there
 * (1. 1. 1.). Also one of which only a number is written yet. Other items can be read on their own.
 */
const NEEDS_LIST_ABOVE = /^(?:[ \t]|[01][.)][ \t]|\d{1,9}[.)]?$)/;

/**
 * Where the last block above `text`'s open one ends (after a blank line, outside code and what belongs to an item),
 * or -1. `from` is 0 or such a place that is already known.
 */
function lastBlockEnd(text: string, from: number): number {
  let fence = "";
  let isAfterBlank = false;
  let end = -1;
  for (let at = from; at < text.length; ) {
    const newline = text.indexOf("\n", at);
    const next = newline < 0 ? text.length : newline + 1;
    const line = text.slice(at, newline < 0 ? next : newline);
    if (fence) {
      const marks = line.trim();
      const isClosing =
        fence === "$$"
          ? marks.endsWith("$$")
          : marks.length >= fence.length && marks === fence[0].repeat(marks.length);
      if (isClosing) fence = "";
      isAfterBlank = false;
    } else if (!line) {
      isAfterBlank = true;
    } else {
      if (isAfterBlank && !NEEDS_LIST_ABOVE.test(line)) end = at;
      isAfterBlank = false;
      const opening = line.trimStart();
      const isFormula = opening.startsWith("$$") && !opening.includes("$$", 2);
      fence = isFormula ? "$$" : (FENCE_LINE.exec(line)?.[1] ?? "");
    }
    at = next;
  }
  return end;
}

export function parseStreamingBlocksCached(raw: string, cacheKey = "default"): ContentBlock[] {
  if (!raw) return [];
  const slot = getOrCreateSlot(cacheKey);

  // Locate the last top-level `\n\n` boundary outside fenced code blocks on raw text first,
  // so `remendStreamingMarkdown` only ever runs on the small active open tail instead of O(N) full text.
  const known =
    slot.lastSplitPrefix && raw.startsWith(slot.lastSplitPrefix) ? slot.lastSplitPrefix.length : 0;
  const splitIdx = Math.max(known, lastBlockEnd(raw, known));

  if (splitIdx <= 0) {
    return parseContentPart(remendStreamingMarkdown(raw)).blocks;
  }

  let prefix: ParsedPart | undefined;
  if (splitIdx === known && slot.lastPart) {
    // Fast path: prefix unchanged since last tick — zero slice/Map hash overhead
    prefix = slot.lastPart;
  } else {
    const completedPrefix = raw.slice(0, splitIdx);
    const prevPrefix = slot.lastSplitPrefix;
    const prevPart = slot.lastPart;
    slot.lastSplitPrefix = completedPrefix;

    prefix = slot.prefixBlockCache.get(completedPrefix);
    if (!prefix) {
      const before =
        prevPrefix && completedPrefix.startsWith(prevPrefix)
          ? (prevPart ?? slot.prefixBlockCache.get(prevPrefix))
          : undefined;
      if (before) {
        const added = parseContentPart(completedPrefix.slice(prevPrefix.length), before.lists);
        prefix = { blocks: [...before.blocks, ...added.blocks], lists: added.lists };
      } else {
        prefix = parseContentPart(completedPrefix);
      }
      if (slot.prefixBlockCache.size >= MAX_PREFIXES_PER_SLOT) {
        const firstKey = slot.prefixBlockCache.keys().next().value;
        if (firstKey !== undefined) slot.prefixBlockCache.delete(firstKey);
      }
      slot.prefixBlockCache.set(completedPrefix, prefix);
    }
    slot.lastPart = prefix;
  }

  const openTail = remendStreamingMarkdown(raw.slice(splitIdx));
  if (!openTail.trim()) return prefix.blocks;
  return [...prefix.blocks, ...parseContentPart(openTail, prefix.lists).blocks];
}

export interface StreamPacer {
  push: (content: string, reasoning?: string) => void;
  flushAll: () => void;
  stop: () => void;
}

/** Follows how long the block being written has become, scanning only new lines incrementally. */
function createOpenBlock(): { add: (delta: string) => void; chars: () => number } {
  let open = "";
  let scannedAt = 0;
  let fence = "";
  let isAfterBlank = false;
  return {
    add(delta) {
      open += delta;
      let end = -1;
      // Only scan complete lines (`\n`-terminated) so partial trailing lines are re-checked once completed
      while (scannedAt < open.length) {
        const nl = open.indexOf("\n", scannedAt);
        if (nl < 0) break;
        const line = open.slice(scannedAt, nl);
        if (fence) {
          const marks = line.trim();
          const isClosing =
            fence === "$$"
              ? marks.endsWith("$$")
              : marks.length >= fence.length && marks === fence[0].repeat(marks.length);
          if (isClosing) fence = "";
          isAfterBlank = false;
        } else if (!line) {
          isAfterBlank = true;
        } else {
          if (isAfterBlank && !NEEDS_LIST_ABOVE.test(line)) end = scannedAt;
          isAfterBlank = false;
          const opening = line.trimStart();
          const isFormula = opening.startsWith("$$") && !opening.includes("$$", 2);
          fence = isFormula ? "$$" : (FENCE_LINE.exec(line)?.[1] ?? "");
        }
        scannedAt = nl + 1;
      }
      if (end > 0) {
        open = open.slice(end);
        scannedAt = Math.max(0, scannedAt - end);
      }
    },
    chars: () => open.length,
  };
}

/** Up to this length the open block is drawn again with every commit (about 5 ms for 4,000 characters). */
const FULL_PACE_CHARS = 4000;
const MAX_COMMIT_GAP_MS = 200;

/**
 * Adaptive EMA-rate token pacer with instant first-token emission and ~40ms
 * commit cadence: absorbs irregular local N-gram bursts so the UI never freezes
 * between bursts, while keeping fast cloud/Apple Silicon models responsive.
 */
export function createStreamPacer(
  onEmit: (contentDelta: string, reasoningDelta: string) => void,
  commitMs = 40,
): StreamPacer {
  const TARGET_BUFFER_MS = 90;
  const MIN_CPS = 24;
  const MAX_CPS = 450;
  const EMA_ALPHA = 0.25;
  // Whatever has piled up is shown within this time, however fast the model writes
  const MAX_LAG_SEC = 0.25;

  let contentBuf = "";
  let reasoningBuf = "";
  let timer: ReturnType<typeof setInterval> | null = null;
  let emaCps = 38;
  let lastPushAt = 0;
  let carryChars = 0;
  let lastEmitAt = 0;
  const openContent = createOpenBlock();
  const openReasoning = createOpenBlock();

  const takeCount = (buf: string, count: number): [string, string] => {
    if (!buf || count <= 0) return ["", buf];
    let end = Math.min(buf.length, count);
    const code = buf.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff && end < buf.length) {
      end += 1;
    }
    return [buf.slice(0, end), buf.slice(end)];
  };

  const stopTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const tick = () => {
    if (!contentBuf && !reasoningBuf) {
      stopTimer();
      return;
    }
    const now = Date.now();
    const idleMs = lastPushAt > 0 ? now - lastPushAt : 0;
    const totalPending = contentBuf.length + reasoningBuf.length;
    const targetBufChars = (emaCps * TARGET_BUFFER_MS) / 1000;

    // Speed up smoothly when buffer exceeds 120ms cushion or input has paused to drain
    let desiredCps = emaCps;
    if (idleMs > 240) {
      desiredCps = Math.max(emaCps * 1.8, 72);
    } else if (totalPending > targetBufChars) {
      const excessRatio = (totalPending - targetBufChars) / Math.max(12, targetBufChars);
      desiredCps = Math.min(MAX_CPS, emaCps * (1 + excessRatio * 0.9));
    } else {
      desiredCps = Math.max(MIN_CPS, emaCps * 0.85);
    }

    desiredCps = Math.max(desiredCps, totalPending / MAX_LAG_SEC);

    carryChars += (desiredCps * commitMs) / 1000;
    const openChars = (reasoningBuf ? openReasoning : openContent).chars();
    const gap = Math.min(MAX_COMMIT_GAP_MS, (commitMs * openChars) / FULL_PACE_CHARS);
    // Timers fire a little early or late, so the tick nearest to the gap counts
    if (gap > commitMs && now - lastEmitAt < gap - commitMs / 2) return;
    lastEmitAt = now;
    const emitBudget = Math.max(1, Math.floor(carryChars));
    carryChars = Math.max(0, carryChars - emitBudget);

    let cOut = "";
    let rOut = "";
    if (reasoningBuf) {
      [rOut, reasoningBuf] = takeCount(reasoningBuf, emitBudget);
    }
    const rem = Math.max(1, emitBudget - rOut.length);
    if (contentBuf) {
      [cOut, contentBuf] = takeCount(contentBuf, rem);
    }

    if (cOut || rOut) {
      openContent.add(cOut);
      openReasoning.add(rOut);
      onEmit(cOut, rOut);
    }
    if (!contentBuf && !reasoningBuf) {
      stopTimer();
    }
  };

  return {
    push(content: string, reasoning = "") {
      const added = content.length + reasoning.length;
      if (added === 0) return;
      const now = Date.now();
      if (lastPushAt > 0) {
        const dtSec = Math.max(0.02, (now - lastPushAt) / 1000);
        const instantCps = Math.min(MAX_CPS, Math.max(MIN_CPS, added / dtSec));
        emaCps = emaCps * (1 - EMA_ALPHA) + instantCps * EMA_ALPHA;
      }
      lastPushAt = now;
      // Preserve true TTFT: emit the very first chunk immediately when small instead of waiting 40ms
      if (lastEmitAt === 0 && !contentBuf && !reasoningBuf && added <= 160) {
        lastEmitAt = now;
        if (content) openContent.add(content);
        if (reasoning) openReasoning.add(reasoning);
        onEmit(content, reasoning);
        return;
      }
      if (content) contentBuf += content;
      if (reasoning) reasoningBuf += reasoning;
      if (timer === null) {
        timer = setInterval(tick, commitMs);
      }
    },
    flushAll() {
      stopTimer();
      carryChars = 0;
      lastEmitAt = Date.now();
      if (contentBuf || reasoningBuf) {
        const c = contentBuf;
        const r = reasoningBuf;
        contentBuf = "";
        reasoningBuf = "";
        openContent.add(c);
        openReasoning.add(r);
        onEmit(c, r);
      }
    },
    stop() {
      stopTimer();
      carryChars = 0;
      contentBuf = "";
      reasoningBuf = "";
    },
  };
}
