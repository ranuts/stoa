export type SyntaxTokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "type" | "property";

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const KEYWORDS = new Set([
  // JS / TS
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "switch",
  "case", "break", "continue", "import", "export", "from", "default", "async", "await",
  "try", "catch", "finally", "throw", "new", "class", "extends", "implements", "interface",
  "type", "enum", "true", "false", "null", "undefined", "void", "typeof", "as", "in", "of",
  // Python
  "def", "lambda", "with", "yield", "pass", "None", "True", "False", "elif", "except", "raise", "and", "or", "not",
  // Rust / Go
  "fn", "pub", "struct", "impl", "trait", "match", "mut", "use", "mod", "crate", "self", "Self",
  "func", "package", "defer", "go", "chan", "select", "range", "map", "nil",
  // SQL / Bash
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE", "JOIN", "ORDER", "BY", "GROUP", "LIMIT",
  "echo", "export", "fi", "then", "done", "do", "local",
]);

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
 * Lightweight zero-dependency code tokenizer covering TS/JS, Python, Rust, Go,
 * JSON, Bash, SQL, and CSS. Caps token count on huge blocks to keep native
 * `<Text>` rendering instant during streaming.
 */
export function tokenizeCode(code: string, lang: string): SyntaxToken[] {
  if (!code) return [];
  const lower = (lang || "").toLowerCase();
  if (lower === "text" || lower === "txt" || lower === "plain" || code.length > 8000) {
    return [{ kind: "plain", text: code }];
  }

  const tokens: SyntaxToken[] = [];
  const isHashComment = ["py", "python", "sh", "bash", "zsh", "yaml", "yml", "toml"].includes(lower);
  const re = isHashComment
    ? /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: "plain", text: code.slice(last, m.index) });
    }
    const raw = m[0];
    let kind: SyntaxTokenKind = "plain";
    if (raw.startsWith("//") || raw.startsWith("/*") || (isHashComment && raw.startsWith("#"))) {
      kind = "comment";
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith("`")) {
      kind = lower === "json" && code[m.index + raw.length] === ":" ? "property" : "string";
    } else if (/^\d/.test(raw)) {
      kind = "number";
    } else if (KEYWORDS.has(raw)) {
      kind = "keyword";
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(raw)) {
      kind = "type";
    }
    tokens.push({ kind, text: raw });
    last = m.index + raw.length;
  }

  if (last < code.length) {
    tokens.push({ kind: "plain", text: code.slice(last) });
  }
  return tokens.length > 0 ? tokens : [{ kind: "plain", text: code }];
}
