import type { MemoryItem } from "../types";

const lastSegment = (path: string): string => path.split(/[/\\]/).filter(Boolean).at(-1) ?? "";

/** The scope of what is remembered in a workspace: its full path, as folders in different places share names. */
export function workspaceScopeName(workspaceDir?: string): string {
  if (!workspaceDir || !lastSegment(workspaceDir)) return "global";
  return workspaceDir.replace(/[/\\]+$/, "");
}

/** How a scope is shown: the name of its folder. */
export function scopeLabel(scope: string): string {
  return lastSegment(scope) || scope;
}

/** Whether something remembered in `scope` applies in `activeScope`. Older entries only know the name of their folder. */
export function scopeCovers(scope: string | undefined, activeScope: string): boolean {
  if (!scope || scope === "global" || scope === activeScope) return true;
  return !/[/\\]/.test(scope) && scope === lastSegment(activeScope);
}

function tokenizeForRecall(text: string): string[] {
  const lower = text.toLowerCase();
  const terms = new Set<string>();
  let word = "";
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    const code = lower.charCodeAt(i);
    const isAsciiWord =
      (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || ch === "_" || ch === "-";
    if (isAsciiWord) {
      word += ch;
    } else {
      if (word.length >= 2) terms.add(word);
      word = "";
      // CJK bigrams
      if (code >= 0x4e00 && code <= 0x9fff && i + 1 < lower.length) {
        const nextCode = lower.charCodeAt(i + 1);
        if (nextCode >= 0x4e00 && nextCode <= 0x9fff) {
          terms.add(lower.slice(i, i + 2));
        }
      }
    }
  }
  if (word.length >= 2) terms.add(word);
  return Array.from(terms);
}

/**
 * Selects the most relevant enabled memories for the current prompt and
 * workspace so long memory banks never bloat the model context window.
 */
export function selectRelevantMemories(
  memories: MemoryItem[],
  query: string,
  workspaceDir?: string,
  maxItems = 8,
): MemoryItem[] {
  const activeScope = workspaceScopeName(workspaceDir);
  const enabled = memories.filter((m) => {
    if (!m.enabled || m.content.trim().length === 0) return false;
    return scopeCovers(m.scope, activeScope);
  });
  if (enabled.length <= maxItems) return enabled;
  const terms = tokenizeForRecall(query);

  const scored = enabled.map((item) => {
    const isGlobal = (item.scope || "global") === "global";
    let score = isGlobal ? 2 : 4;

    const haystack = item.content.toLowerCase();
    for (const term of terms) {
      if (haystack.includes(term)) score += 3;
    }
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score || b.item.createdAt - a.item.createdAt);
  return scored.slice(0, maxItems).map((s) => s.item);
}

const EXPLICIT_MEMORY_PREFIXES = [
  "记住：",
  "记住:",
  "请记住：",
  "请记住:",
  "帮我记住：",
  "帮我记住:",
  "remember that ",
  "remember: ",
  "please remember ",
];

/**
 * Detects explicit user preference / "remember this" statements so Stoa can
 * offer or auto-capture durable memory entries deterministically.
 */
export function extractExplicitMemory(userText: string): string | null {
  const trimmed = userText.trim();
  const lower = trimmed.toLowerCase();
  for (const prefix of EXPLICIT_MEMORY_PREFIXES) {
    if (lower.startsWith(prefix)) {
      const fact = trimmed.slice(prefix.length).trim();
      if (fact.length >= 4 && fact.length <= 240) return fact;
    }
  }
  return null;
}

const IMPLICIT_PREFERENCE_PATTERNS: RegExp[] = [
  /(?:我习惯用|我偏好|以后请用|默认请用|本项目使用|我们项目用|我的技术栈是)([^。\n!?！？]{3,120})/,
  /\b(?:i prefer|always use|please always|my tech stack is|this project uses)\s+([^.\n!?]{4,120})/i,
];

/**
 * Lightweight background extractor capturing durable user preferences or stack
 * facts from conversation turns without requiring an extra LLM round-trip.
 */
export function extractImplicitMemories(
  userText: string,
  scope = "global",
): MemoryItem[] {
  const trimmed = userText.trim();
  if (!trimmed || trimmed.length > 600) return [];
  const found: MemoryItem[] = [];
  const now = Date.now();
  for (const re of IMPLICIT_PREFERENCE_PATTERNS) {
    const m = trimmed.match(re);
    if (m && m[0]) {
      const fact = m[0].trim();
      if (fact.length >= 6 && fact.length <= 180) {
        found.push({
          id: `mem-${now.toString(36)}-${found.length + 1}`,
          content: fact,
          enabled: true,
          createdAt: now,
          scope,
        });
      }
    }
  }
  return found;
}

export const MEMORY_LIMIT = 120;

/**
 * Deduplicates incoming memory candidates against existing memories using
 * normalized text and token Jaccard similarity (>= 0.72 treated as duplicate).
 */
export function mergeMemories(existing: MemoryItem[], incoming: MemoryItem[]): MemoryItem[] {
  if (incoming.length === 0) return existing;
  const result = [...existing];
  for (const cand of incoming) {
    const normCand = cand.content.trim().toLowerCase();
    if (!normCand) continue;
    const candTerms = new Set(tokenizeForRecall(normCand));
    const candScope = cand.scope ?? "global";
    const isDup = result.some((item) => {
      if (!scopeCovers(item.scope, candScope)) return false;
      const normItem = item.content.trim().toLowerCase();
      if (normItem === normCand || normItem.includes(normCand) || normCand.includes(normItem)) {
        return true;
      }
      if (candTerms.size === 0) return false;
      const itemTerms = new Set(tokenizeForRecall(normItem));
      let inter = 0;
      for (const t of candTerms) {
        if (itemTerms.has(t)) inter++;
      }
      const union = candTerms.size + itemTerms.size - inter;
      return union > 0 && inter / union >= 0.72;
    });
    if (!isDup) {
      result.unshift(cand);
    }
  }
  // A list that is longer already loses one for one, not everything above the limit
  return result.slice(0, Math.max(MEMORY_LIMIT, existing.length));
}

/**
 * Adds what the person asked to remember. Only the very same words count as known: a correction can
 * differ in a single one. `dropped` had to make room for it in a full list.
 */
export function rememberFact(
  existing: MemoryItem[],
  item: MemoryItem,
): { memories: MemoryItem[]; dropped: MemoryItem | undefined } {
  const words = (m: MemoryItem) => m.content.trim().toLowerCase();
  const known = existing.find(
    (m) => words(m) === words(item) && scopeCovers(m.scope, item.scope ?? "global"),
  );
  if (known) {
    const memories = existing.map((m) => (m === known ? { ...m, enabled: true } : m));
    return { memories, dropped: undefined };
  }
  const memories = [item, ...existing].slice(0, Math.max(MEMORY_LIMIT, existing.length));
  return { memories, dropped: existing.find((m) => !memories.includes(m)) };
}

/** Adds what was only gathered from the conversation, as far as there is room: nothing goes for it. */
export function addGathered(existing: MemoryItem[], candidates: MemoryItem[]): MemoryItem[] {
  return mergeMemories(existing, candidates.slice(0, Math.max(0, MEMORY_LIMIT - existing.length)));
}
