import { beautifyLatex as ranBeautifyLatex } from "ranlexer/markdown";

const MAX_DEPTH = 60;

function zip(from: string, to: string): Record<string, string> {
  const targets = Array.from(to);
  return Object.fromEntries(Array.from(from).map((ch, i) => [ch, targets[i]]));
}

const SUPERSCRIPTS = zip("0123456789+-=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ");
const SUBSCRIPTS = zip("0123456789+-=()in", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ᵢₙ");
/** Only letters most fonts have; the others stay plain. */
const DOUBLE_STRUCK = zip("CHNPQRZ", "ℂℍℕℙℚℝℤ");
const SCRIPT_LETTERS = zip("BEFHILMR", "ℬℰℱℋℐℒℳℛ");

/** Adds to the symbols ranlexer knows; a name in neither is shown as a word. */
const SYMBOLS: Record<string, string> = {
  varepsilon: "ε", zeta: "ζ", eta: "η", vartheta: "ϑ", iota: "ι", kappa: "κ", nu: "ν", xi: "ξ",
  varpi: "ϖ", rho: "ρ", varrho: "ϱ", varsigma: "ς", upsilon: "υ", varphi: "φ", chi: "χ", psi: "ψ",
  Gamma: "Γ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ",
  ldots: "…", cdots: "⋯", dots: "…", dotsc: "…", dotsb: "⋯", vdots: "⋮", ddots: "⋱",
  ast: "*", star: "⋆", circ: "∘", bullet: "•", oplus: "⊕", ominus: "⊖", otimes: "⊗", odot: "⊙",
  equiv: "≡", sim: "∼", simeq: "≃", cong: "≅", propto: "∝", asymp: "≍", doteq: "≐",
  coloneqq: "≔", triangleq: "≜", ll: "≪", gg: "≫", lt: "<", gt: ">", leqslant: "≤", geqslant: "≥",
  prec: "≺", succ: "≻", perp: "⊥", parallel: "∥", mid: "|", vert: "|", lvert: "|", rvert: "|",
  Vert: "‖", lVert: "‖", rVert: "‖", langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋",
  lceil: "⌈", rceil: "⌉", lbrace: "{", rbrace: "}", lbrack: "[", rbrack: "]", backslash: "\\",
  emptyset: "∅", varnothing: "∅", setminus: "∖", subseteq: "⊆", supset: "⊃", supseteq: "⊇",
  nsubseteq: "⊈", ni: "∋", nexists: "∄", land: "∧", wedge: "∧", lor: "∨", vee: "∨", neg: "¬", lnot: "¬",
  implies: "⟹", impliedby: "⟸", iff: "⟺", Leftrightarrow: "⇔", leftrightarrow: "↔", mapsto: "↦",
  gets: "←", longrightarrow: "⟶", longleftarrow: "⟵", Longrightarrow: "⟹", uparrow: "↑",
  downarrow: "↓", hookrightarrow: "↪", rightharpoonup: "⇀", rightleftharpoons: "⇌", leadsto: "⇝",
  hbar: "ℏ", ell: "ℓ", Re: "ℜ", Im: "ℑ", aleph: "ℵ", wp: "℘", angle: "∠", triangle: "△",
  square: "□", Box: "□", blacksquare: "■", checkmark: "✓", prime: "′", dagger: "†", dag: "†",
  degree: "°", because: "∵", therefore: "∴", vdash: "⊢", models: "⊨", top: "⊤", bot: "⊥",
  quad: "  ", qquad: "  ", enspace: " ", thinspace: " ", colon: ":", imath: "i", jmath: "j",
};

/** Operators that carry limits, which are written together and set off from what follows. */
const BIG_OPERATORS: Record<string, string> = {
  sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭", oint: "∮",
  bigcup: "⋃", bigcap: "⋂", bigoplus: "⨁", bigotimes: "⨂", bigvee: "⋁", bigwedge: "⋀",
};
const LIMIT_WORDS = words("lim limsup liminf max min sup inf argmax argmin");
const FUNCTIONS = words(
  "sin cos tan cot sec csc sinh cosh tanh coth arcsin arccos arctan log ln lg exp det dim ker deg gcd hom arg Pr",
);

const ACCENTS: Record<string, { mark: string; name: string }> = {
  hat: { mark: "\u0302", name: "hat" },
  widehat: { mark: "\u0302", name: "hat" },
  bar: { mark: "\u0304", name: "bar" },
  overline: { mark: "\u0304", name: "bar" },
  tilde: { mark: "\u0303", name: "tilde" },
  widetilde: { mark: "\u0303", name: "tilde" },
  vec: { mark: "\u20d7", name: "vec" },
  overrightarrow: { mark: "\u20d7", name: "vec" },
  dot: { mark: "\u0307", name: "dot" },
  ddot: { mark: "\u0308", name: "ddot" },
  check: { mark: "\u030c", name: "check" },
  breve: { mark: "\u0306", name: "breve" },
  acute: { mark: "\u0301", name: "acute" },
  grave: { mark: "\u0300", name: "grave" },
  mathring: { mark: "\u030a", name: "ring" },
};

const VERBATIM = words("text textrm textbf textit texttt textsf textnormal emph mbox hbox");
const PLAIN_STYLES = words(
  "mathrm mathbf mathit mathsf mathtt mathnormal mathfrak boldsymbol bm pmb underline boxed fbox",
);
/** Say how big or in which style, which plain text cannot show. */
const SILENT = words(
  "displaystyle textstyle scriptstyle scriptscriptstyle limits nolimits nonumber notag bf rm it hline allowbreak",
);
const SIZING = words(
  "left right middle big Big bigg Bigg bigl bigr bigm Bigl Bigr Bigm biggl biggr biggm Biggl Biggr Biggm",
);
const FRACTIONS = words("frac dfrac tfrac cfrac");
const MATRIX_FENCES: Record<string, [string, string]> = {
  matrix: ["", ""], smallmatrix: ["", ""], array: ["", ""],
  pmatrix: ["(", ")"], bmatrix: ["[", "]"], Bmatrix: ["{", "}"], vmatrix: ["|", "|"], Vmatrix: ["‖", "‖"],
};
const NEGATED: Record<string, string> = { "=": "≠", "∈": "∉", "⊂": "⊄", "⊆": "⊈", "≡": "≢", "∃": "∄" };

/** Leaves out what every object has, such as `constructor`. */
function entryOf<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

interface Piece {
  text: string;
  end: number;
  /** A word, kept apart from the letters around it. */
  word?: boolean;
  /** An operator that had limits, kept apart from what follows. */
  limited?: boolean;
}

function words(list: string): Set<string> {
  return new Set(list.split(" "));
}

const isLetter = (ch: string | undefined) => ch !== undefined && /^[A-Za-z]$/.test(ch);
const isWordChar = (ch: string | undefined) => ch !== undefined && /^[0-9A-Za-z\u0370-\u03ff]$/.test(ch);

function skipSpaces(src: string, from: number): number {
  let i = from;
  while (i < src.length && /\s/.test(src[i])) i++;
  return i;
}

/** The text between a bracket and its partner; one that is still being written runs to the end. */
function readBracket(src: string, from: number, open = "{", close = "}"): { inner: string; end: number } | null {
  const start = skipSpaces(src, from);
  if (src[start] !== open) return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === open) depth++;
    else if (src[i] === close && --depth === 0) return { inner: src.slice(start + 1, i), end: i + 1 };
  }
  return { inner: src.slice(start + 1), end: src.length };
}

/** One argument of a command or script: a group, a command with its own arguments, or a character. */
function readArgument(src: string, from: number, depth: number): Piece {
  const group = readBracket(src, from);
  if (group) return { text: render(group.inner, depth + 1).trim(), end: group.end };
  const i = skipSpaces(src, from);
  if (i >= src.length) return { text: "", end: src.length };
  if (src[i] === "\\") {
    return depth > MAX_DEPTH ? { text: src.slice(i), end: src.length } : readCommand(src, i, depth + 1);
  }
  const ch = String.fromCodePoint(src.codePointAt(i) ?? 0);
  return { text: ch, end: i + ch.length };
}

function small(text: string, table: Record<string, string>): string | null {
  const chars = Array.from(text.replace(/\s/g, ""));
  return chars.length > 0 && chars.every((ch) => table[ch] !== undefined)
    ? chars.map((ch) => table[ch]).join("")
    : null;
}

function writeScript(kind: "^" | "_", text: string, next: string | undefined, plain = false): string {
  if (!text) return "";
  if (kind === "^" && text === "∘") return "°";
  if (kind === "^" && /^′+$/.test(text)) return text;
  const compact = plain ? null : small(text, kind === "^" ? SUPERSCRIPTS : SUBSCRIPTS);
  if (compact) return compact;
  const isShort = Array.from(text).length === 1 || (kind === "_" && /^[0-9A-Za-z]+$/.test(text));
  return isShort && !isWordChar(next) ? `${kind}${text}` : `${kind}(${text})`;
}

/** The limits after an operator, both small or both plain. */
function readLimits(src: string, from: number, depth: number): { text: string; end: number } {
  const found: Partial<Record<"_" | "^", string>> = {};
  let end = from;
  for (;;) {
    const i = skipSpaces(src, end);
    const placement = /^\\(?:no)?limits(?![A-Za-z])/.exec(src.slice(i, i + 10));
    if (placement) {
      end = i + placement[0].length;
      continue;
    }
    const kind = src[i];
    if ((kind !== "_" && kind !== "^") || found[kind] !== undefined) break;
    const arg = readArgument(src, i + 1, depth);
    found[kind] = arg.text;
    end = arg.end;
  }
  const { _: low = "", "^": high = "" } = found;
  const plain =
    (low !== "" && !small(low, SUBSCRIPTS)) || (high !== "" && !small(high, SUPERSCRIPTS));
  return {
    text: writeScript("_", low, undefined, plain) + writeScript("^", high, undefined, plain),
    end,
  };
}

function readOperator(name: string, src: string, from: number, depth: number, word: boolean): Piece {
  const limits = readLimits(src, from, depth);
  return { text: name + limits.text, end: limits.end, word, limited: limits.text !== "" };
}

/** Cuts at every `\\` and `&` that belongs to this environment and not to a group or one inside it. */
function splitRows(body: string): string[][] {
  const rows: string[][] = [[""]];
  const add = (text: string) => {
    const row = rows[rows.length - 1];
    row[row.length - 1] += text;
  };
  let depth = 0;
  for (let i = 0; i < body.length; ) {
    const env = /^\\(begin|end)(?![A-Za-z])/.exec(body.slice(i, i + 7));
    if (env) {
      depth += env[1] === "begin" ? 1 : -1;
      add(env[0]);
      i += env[0].length;
    } else if (body.startsWith("\\\\", i) && depth === 0) {
      const gap = /^\\\\\*?(?:\s*\[\s*-?[\d.]+\s*[a-z]+\s*\])?/.exec(body.slice(i));
      rows.push([""]);
      i += gap ? gap[0].length : 2;
    } else if (body[i] === "\\") {
      add(body.slice(i, i + 2));
      i += 2;
    } else if (body[i] === "&" && depth === 0) {
      rows[rows.length - 1].push("");
      i++;
    } else {
      if (body[i] === "{") depth++;
      else if (body[i] === "}") depth--;
      add(body[i]);
      i++;
    }
  }
  return rows;
}

function readEnvironment(src: string, from: number, depth: number): Piece {
  const name = readBracket(src, from);
  if (!name) return { text: "", end: from };
  const marker = /\\(begin|end)\s*\{[^}]*\}/g;
  marker.lastIndex = name.end;
  let open = 1;
  let bodyEnd = src.length;
  let end = src.length;
  for (let m = marker.exec(src); m; m = marker.exec(src)) {
    open += m[1] === "begin" ? 1 : -1;
    if (open === 0) {
      bodyEnd = m.index;
      end = m.index + m[0].length;
      break;
    }
  }
  const kind = name.inner.replace("*", "").trim();
  let start = name.end;
  if (kind === "array" || kind === "alignedat" || kind === "alignat") {
    start = Math.min(readBracket(src, start)?.end ?? start, bodyEnd);
  }
  const rows = splitRows(src.slice(start, bodyEnd))
    .map((row) => row.map((cell) => render(cell, depth + 1).trim()))
    .filter((row) => row.some(Boolean));
  const fence = entryOf(MATRIX_FENCES, kind);
  if (fence) return { text: fence[0] + rows.map((r) => r.join(", ")).join("; ") + fence[1], end };
  if (kind === "cases") {
    return { text: `{ ${rows.map((r) => r.filter(Boolean).join("  ")).join("; ")} }`, end };
  }
  return { text: rows.map((r) => r.filter(Boolean).join(" ")).join("\n"), end };
}

function writeAccent(text: string, accent: { mark: string; name: string }): string {
  if (!text) return "";
  return Array.from(text).length === 1 ? (text + accent.mark).normalize("NFC") : `${accent.name}(${text})`;
}

function verbatim(text: string, depth: number): string {
  return text
    .replace(/\$([^$]+)\$/g, (_, math: string) => render(math, depth + 1))
    .replace(/\\([_%&#${} ])/g, "$1");
}

/** Reads the command at `from`, where its backslash is, with everything that belongs to it. */
function readCommand(src: string, from: number, depth: number): Piece {
  let end = from + 1;
  while (isLetter(src[end])) end++;
  const name = src.slice(from + 1, end);
  const arg = (at = end) => readArgument(src, at, depth);

  if (!name) {
    const ch = src[end];
    if (ch === undefined) return { text: "\\", end };
    if (ch === "\\") return { text: "\n", end: end + 1 };
    if (ch === "|") return { text: "‖", end: end + 1 };
    if (",;:> \n".includes(ch)) return { text: " ", end: end + 1 };
    if ("!()[]".includes(ch)) return { text: "", end: end + 1 };
    return { text: ch, end: end + 1 };
  }
  if (SILENT.has(name)) return { text: "", end: skipSpaces(src, end) };
  if (SIZING.has(name)) {
    const next = skipSpaces(src, end);
    return { text: "", end: src[next] === "." && /^(?:left|right|middle)$/.test(name) ? next + 1 : next };
  }
  if (name === "begin") return readEnvironment(src, end, depth);
  if (FRACTIONS.has(name)) {
    const top = arg();
    const bottom = arg(top.end);
    return { text: `(${top.text})/(${bottom.text})`, end: bottom.end };
  }
  if (name === "binom" || name === "dbinom" || name === "tbinom") {
    const n = arg();
    const k = arg(n.end);
    return { text: `C(${n.text}, ${k.text})`, end: k.end };
  }
  if (name === "sqrt") {
    const index = src[skipSpaces(src, end)] === "[" ? readBracket(src, end, "[", "]") : null;
    const degree = index ? render(index.inner, depth + 1).trim() : "";
    const body = arg(index?.end);
    const prefix = degree ? (small(degree, SUPERSCRIPTS) ?? `(${degree})`) : "";
    return { text: `${prefix}√(${body.text})`, end: body.end };
  }
  if (VERBATIM.has(name)) {
    const group = readBracket(src, end);
    if (group) return { text: verbatim(group.inner, depth), end: group.end };
  }
  if (name === "operatorname") {
    const star = src[end] === "*" ? 1 : 0;
    const operator = arg(end + star);
    return readOperator(operator.text, src, operator.end, depth, true);
  }
  if (PLAIN_STYLES.has(name)) {
    const body = arg();
    return { ...body, word: /^[A-Za-z]{2,}$/.test(body.text) };
  }
  if (name === "mathbb" || name === "mathcal" || name === "mathscr") {
    const body = arg();
    const letters = name === "mathbb" ? DOUBLE_STRUCK : SCRIPT_LETTERS;
    return { text: Array.from(body.text).map((ch) => letters[ch] ?? ch).join(""), end: body.end };
  }
  const accent = entryOf(ACCENTS, name);
  if (accent) {
    const body = arg();
    return { text: writeAccent(body.text, accent), end: body.end };
  }
  const bigOperator = entryOf(BIG_OPERATORS, name);
  if (bigOperator) return readOperator(bigOperator, src, end, depth, false);
  if (LIMIT_WORDS.has(name)) return readOperator(name, src, end, depth, true);
  if (FUNCTIONS.has(name)) return { text: name, end, word: true };
  if (name === "underbrace" || name === "overbrace") {
    const body = arg();
    return { text: `(${body.text})`, end: body.end };
  }
  if (name === "overset" || name === "stackrel" || name === "underset") {
    const mark = arg();
    const base = arg(mark.end);
    return {
      text: base.text + writeScript(name === "underset" ? "_" : "^", mark.text, undefined),
      end: base.end,
    };
  }
  if (name === "xrightarrow" || name === "xleftarrow") {
    const below = src[skipSpaces(src, end)] === "[" ? readBracket(src, end, "[", "]") : null;
    const above = arg(below?.end);
    const low = below ? writeScript("_", render(below.inner, depth + 1).trim(), undefined, true) : "";
    const arrow = name === "xrightarrow" ? "→" : "←";
    return { text: `${arrow}${low}${writeScript("^", above.text, undefined, true)}`, end: above.end, limited: true };
  }
  if (name === "substack") {
    const body = arg();
    return { text: body.text.replace(/\s*\n\s*/g, ", "), end: body.end };
  }
  if (name === "not") {
    const next = arg();
    return { text: entryOf(NEGATED, next.text) ?? `${next.text}\u0338`, end: next.end };
  }
  if (name === "bmod") return { text: "mod", end, word: true };
  if (name === "pmod" || name === "tag") {
    const body = arg();
    return { text: name === "pmod" ? ` (mod ${body.text})` : `  (${body.text})`, end: body.end };
  }
  if (name === "textcolor" || name === "colorbox") return arg(arg().end);
  if (name === "color" || name === "label") return { text: "", end: arg().end };
  if (name === "hspace" || name === "vspace" || name === "phantom") return { text: " ", end: arg().end };
  const symbol = entryOf(SYMBOLS, name);
  if (symbol) return { text: symbol, end };

  const known = name in {} ? name : ranBeautifyLatex(`\\${name}`);
  if (known !== name) return { text: known, end };
  const body = src[end] === "{" ? arg() : null;
  return body ? { text: `${name}(${body.text})`, end: body.end, word: true } : { text: name, end, word: true };
}

function render(src: string, depth: number): string {
  if (depth > MAX_DEPTH) return src;
  let out = "";
  let afterWord = false;
  let afterLimits = false;
  const push = (piece: Pick<Piece, "text" | "word" | "limited">) => {
    if (!piece.text) return;
    const last = out[out.length - 1];
    const needsGap =
      (piece.word && (isWordChar(last) || last === ")")) ||
      (afterWord && isWordChar(piece.text[0])) ||
      (afterLimits && !/^[\s,.;)\]}]/.test(piece.text));
    out += needsGap && !/\s/.test(last ?? "") ? ` ${piece.text}` : piece.text;
    afterWord = Boolean(piece.word);
    afterLimits = Boolean(piece.limited);
  };
  for (let i = 0; i < src.length; ) {
    const ch = src[i];
    if (ch === "\\") {
      const piece = readCommand(src, i, depth);
      push(piece);
      i = piece.end;
    } else if (ch === "{") {
      const group = readBracket(src, i);
      push({ text: render(group?.inner ?? "", depth + 1) });
      i = group?.end ?? src.length;
    } else if (ch === "^" || ch === "_") {
      const arg = readArgument(src, i + 1, depth);
      out += writeScript(ch, arg.text, src[arg.end]);
      afterWord = false;
      i = arg.end;
    } else {
      if (ch !== "}") push({ text: ch === "~" || ch === "&" ? " " : ch === "'" ? "′" : ch });
      i++;
    }
  }
  return out;
}

/** Writes a TeX formula as text a person can read. What it does not know stays in it by name. */
export function beautifyLatex(tex: string): string {
  return render(tex, 0)
    .replace(/[ \t]{3,}/g, "  ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .trim();
}
