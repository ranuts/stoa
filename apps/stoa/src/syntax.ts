import { tokenizeCode as ranTokenizeCode } from "ranlexer/stream";

export type SyntaxTokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "type" | "property";

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const LIGHT_COLORS: Record<SyntaxTokenKind, string> = {
  plain: "#111113",
  keyword: "#7c3aed",
  string: "#0f766e",
  comment: "#63636e",
  number: "#c2410c",
  type: "#0369a1",
  property: "#1d4ed8",
};

const DARK_COLORS: Record<SyntaxTokenKind, string> = {
  plain: "#ededef",
  keyword: "#c084fc",
  string: "#34d399",
  comment: "#8e8e98",
  number: "#fb923c",
  type: "#38bdf8",
  property: "#60a5fa",
};

export function syntaxColor(kind: SyntaxTokenKind, isDark: boolean): string {
  return isDark ? DARK_COLORS[kind] : LIGHT_COLORS[kind];
}

const TOKEN_CACHE_MAX = 128;
const tokenCache = new Map<string, SyntaxToken[]>();

/**
 * Deterministic zero-regex code tokenizer powered by `ranlexer` (native TS lexer
 * for TS/JS + O(n) character state machine for Python, Rust, Go, Bash, SQL, JSON, CSS),
 * fronted by a bounded LRU cache so completed code blocks never re-lex during streaming.
 */
export function tokenizeCode(code: string, lang: string): SyntaxToken[] {
  if (!code) return [];
  const lower = (lang || "").trim().toLowerCase();
  if (lower === "text" || lower === "txt" || lower === "plain" || code.length > 8000) {
    return [{ kind: "plain", text: code }];
  }
  const cacheKey = `${lower}\0${code}`;
  const cached = tokenCache.get(cacheKey);
  if (cached) {
    tokenCache.delete(cacheKey);
    tokenCache.set(cacheKey, cached);
    return cached;
  }
  const rawTokens = ranTokenizeCode(code, lower);
  const tokens: SyntaxToken[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const t = rawTokens[i];
    const kind: SyntaxTokenKind = t.kind === "punct" ? "plain" : t.kind;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) {
      prev.text += t.text;
    } else {
      tokens.push({ kind, text: t.text });
    }
  }
  if (tokenCache.size >= TOKEN_CACHE_MAX) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(cacheKey, tokens);
  return tokens;
}
