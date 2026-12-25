/**
 * Unified list search & ranking engine (inspired by DeepSeek Harness TextSearchIndex).
 *
 * Ranking order (lower tier wins; ties preserve original list order):
 *   1. Name / title / label prefix match
 *   2. Name / title / label contiguous substring match
 *   3. Word-start fuzzy subsequence on name / label (e.g. "cpt" -> "compact")
 *   4. Description / secondary text contiguous substring match (optional)
 *
 * Matching is case-, width-, and diacritic-insensitive, and every
 * space-separated query term must match.
 */

export interface SearchableTextFields {
  /** Primary searchable fields (command name, title, label, readable id). */
  names: string[];
  /** Optional secondary fields (description, path, snippet) — substring only. */
  descriptions?: string[];
}

function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Matches `needle` as an ordered subsequence inside `haystack` starting at a
 * word boundary (start of string or after non-alphanumeric separator).
 */
export function matchesWordStartSubsequence(haystack: string, needle: string): boolean {
  if (!needle) return true;
  if (needle.length > haystack.length) return false;
  for (let start = 0; start < haystack.length; start++) {
    const isWordStart =
      start === 0 || !/[a-z0-9]/.test(haystack[start - 1]);
    if (!isWordStart) continue;
    if (haystack[start] !== needle[0]) continue;
    let ni = 1;
    for (let hi = start + 1; hi < haystack.length && ni < needle.length; hi++) {
      if (haystack[hi] === needle[ni]) ni++;
    }
    if (ni === needle.length) return true;
  }
  return false;
}

function scoreSingleTerm(
  fields: SearchableTextFields,
  term: string,
  includeDescriptions: boolean,
): number {
  let best = 0;
  for (const rawName of fields.names) {
    const name = normalizeSearchText(rawName);
    if (!name) continue;
    const stripped = name.startsWith("/") ? name.slice(1) : name;
    if (name.startsWith(term) || stripped.startsWith(term)) return 1;
    if (name.includes(term)) {
      best = best === 0 ? 2 : Math.min(best, 2);
    } else if (
      term.length >= 2 &&
      (matchesWordStartSubsequence(stripped, term) || matchesWordStartSubsequence(name, term))
    ) {
      best = best === 0 ? 3 : Math.min(best, 3);
    }
  }
  if (best > 0) return best;

  if (includeDescriptions && fields.descriptions) {
    for (const rawDesc of fields.descriptions) {
      const desc = normalizeSearchText(rawDesc);
      if (desc && desc.includes(term)) return 4;
    }
  }
  return 0;
}

export function rankSearchItems<T>(
  items: T[],
  query: string,
  extract: (item: T) => SearchableTextFields,
  options?: { includeDescriptions?: boolean },
): T[] {
  const normQuery = normalizeSearchText(query).trim();
  if (!normQuery) return items;
  const terms = normQuery.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return items;
  const includeDesc = options?.includeDescriptions ?? true;

  const scored: Array<{ item: T; rank: number; order: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const fields = extract(items[i]);
    let worstRank = 0;
    let allMatched = true;
    for (const term of terms) {
      const r = scoreSingleTerm(fields, term, includeDesc);
      if (r === 0) {
        allMatched = false;
        break;
      }
      if (r > worstRank) worstRank = r;
    }
    if (allMatched) {
      scored.push({ item: items[i], rank: worstRank, order: i });
    }
  }

  scored.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return scored.map((s) => s.item);
}
