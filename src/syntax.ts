import { tokenizeCode as ranTokenizeCode } from "./vendor/ranlexer/stream/code";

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

/**
 * Deterministic zero-regex code tokenizer powered by `ranlexer` (native TS lexer
 * for TS/JS + O(n) character state machine for Python, Rust, Go, Bash, SQL, JSON, CSS).
 */
export function tokenizeCode(code: string, lang: string): SyntaxToken[] {
  if (!code) return [];
  const lower = (lang || "").trim().toLowerCase();
  if (lower === "text" || lower === "txt" || lower === "plain" || code.length > 8000) {
    return [{ kind: "plain", text: code }];
  }
  return ranTokenizeCode(code, lower).map((t) => ({
    kind: t.kind === "punct" ? "plain" : t.kind,
    text: t.text,
  }));
}
