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
  const enabled = memories.filter((m) => m.enabled && m.content.trim().length > 0);
  if (enabled.length <= maxItems) return enabled;

  const activeScope = workspaceScopeName(workspaceDir);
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
