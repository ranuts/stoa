import type { MemoryItem } from "./types";

/** Extracts a short workspace folder name for scoped memory tagging. */
export function workspaceScopeName(workspaceDir?: string): string {
  if (!workspaceDir) return "global";
  const parts = workspaceDir.replace(/\/+$/, "").split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || "global";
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
    const scope = m.scope || "global";
    return scope === "global" || scope === activeScope;
  });
  if (enabled.length <= maxItems) return enabled;
  const terms = tokenizeForRecall(query);

  const scored = enabled.map((item) => {
    const scope = item.scope || "global";
    let score = 0;
    if (scope === activeScope && activeScope !== "global") score += 4;
    else if (scope === "global") score += 2;
    else score -= 1; // different workspace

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
  _assistantText: string,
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
      const itemScope = item.scope ?? "global";
      if (itemScope !== candScope && itemScope !== "global") return false;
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
  return result.slice(0, 120);
}
