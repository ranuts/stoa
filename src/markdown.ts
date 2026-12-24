export type InlineRun =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "math"; text: string }
  | { type: "link"; text: string; url: string };

export type ContentBlock =
  | { type: "text"; content: string; runs?: InlineRun[] }
  | { type: "heading"; level: 1 | 2 | 3; content: string; runs: InlineRun[] }
  | { type: "list"; ordered: boolean; items: InlineRun[][] }
  | { type: "quote"; content: string; runs: InlineRun[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "math"; content: string }
  | { type: "code"; lang: string; content: string };

const LATEX_SYMBOLS: Array<[RegExp, string]> = [
  [/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)"],
  [/\\sqrt\{([^{}]+)\}/g, "√($1)"],
  [/\\alpha\b/g, "α"],
  [/\\beta\b/g, "β"],
  [/\\gamma\b/g, "γ"],
  [/\\delta\b/g, "δ"],
  [/\\theta\b/g, "θ"],
  [/\\lambda\b/g, "λ"],
  [/\\mu\b/g, "μ"],
  [/\\pi\b/g, "π"],
  [/\\sigma\b/g, "σ"],
  [/\\omega\b/g, "ω"],
  [/\\Sigma\b/g, "Σ"],
  [/\\Delta\b/g, "Δ"],
  [/\\Omega\b/g, "Ω"],
  [/\\sum\b/g, "∑"],
  [/\\prod\b/g, "∏"],
  [/\\int\b/g, "∫"],
  [/\\infty\b/g, "∞"],
  [/\\partial\b/g, "∂"],
  [/\\nabla\b/g, "∇"],
  [/\\le\b|\\leq\b/g, "≤"],
  [/\\ge\b|\\geq\b/g, "≥"],
  [/\\ne\b|\\neq\b/g, "≠"],
  [/\\approx\b/g, "≈"],
  [/\\times\b/g, "×"],
  [/\\cdot\b/g, "·"],
  [/\\pm\b/g, "±"],
  [/\\to\b|\\rightarrow\b/g, "→"],
  [/\\leftarrow\b/g, "←"],
  [/\\Rightarrow\b/g, "⇒"],
  [/\\in\b/g, "∈"],
  [/\^2\b/g, "²"],
  [/\^3\b/g, "³"],
  [/\^n\b/g, "ⁿ"],
  [/_0\b/g, "₀"],
  [/_1\b/g, "₁"],
  [/_2\b/g, "₂"],
  [/_i\b/g, "ᵢ"],
];

/** Converts common LaTeX expressions into clean Unicode math for native text rendering. */
export function beautifyLatex(raw: string): string {
  let out = raw.trim();
  for (const [re, rep] of LATEX_SYMBOLS) {
    out = out.replace(re, rep);
  }
  return out.replace(/\\([a-zA-Z]+)/g, "$1").replace(/[{}]/g, "");
}

/**
 * Splits a single line/paragraph into inline rich runs (**bold** and `code`)
 * so NSH native `<Text>` renders crisp inline emphasis without raw `**` markers.
 */
export function parseInlineRuns(input: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const re =
    /(\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|`[^`\n]+?`|\$(?!\s)([^$\n]+?)(?<!\s)\$|\[[^\]\n]+?\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)<>\]"']+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(input)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ type: "text", text: input.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      runs.push({ type: "bold", text: token.slice(2, -2) });
    } else if (token.startsWith("*") && token.endsWith("*")) {
      runs.push({ type: "italic", text: token.slice(1, -1) });
    } else if (token.startsWith("`") && token.endsWith("`")) {
      runs.push({ type: "code", text: token.slice(1, -1) });
    } else if (token.startsWith("$") && token.endsWith("$") && !/^\$\d/.test(token)) {
      runs.push({ type: "math", text: beautifyLatex(token.slice(1, -1)) });
    } else if (token.startsWith("[")) {
      const lm = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (lm) runs.push({ type: "link", text: lm[1], url: lm[2] });
      else runs.push({ type: "text", text: token });
    } else if (/^https?:\/\//.test(token)) {
      const cleaned = token.replace(/[.,;!?。，；！？]+$/, "");
      const trailing = token.slice(cleaned.length);
      runs.push({ type: "link", text: cleaned, url: cleaned });
      if (trailing) runs.push({ type: "text", text: trailing });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < input.length) {
    runs.push({ type: "text", text: input.slice(lastIndex) });
  }
  return runs.length > 0 ? runs : [{ type: "text", text: input }];
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
}

function parseProseSegment(segment: string): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const lines = segment.split("\n");
  let i = 0;
  let paraBuf: string[] = [];

  const flushPara = () => {
    const joined = paraBuf.join("\n").trim();
    if (joined) {
      blocks.push({ type: "text", content: joined, runs: parseInlineRuns(joined) });
    }
    paraBuf = [];
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      i++;
      continue;
    }

    // 0. Display Math Block ($$ ... $$)
    if (trimmed.startsWith("$$")) {
      flushPara();
      const singleLine = trimmed.match(/^\$\$(.+)\$\$$/);
      if (singleLine) {
        blocks.push({ type: "math", content: beautifyLatex(singleLine[1]) });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur.endsWith("$$")) {
          const before = cur.slice(0, -2).trim();
          if (before) mathLines.push(before);
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: "math", content: beautifyLatex(mathLines.join("\n")) });
      continue;
    }

    // 1. GFM Table (header row + separator row + 0..N data rows)
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      flushPara();
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes("|")) break;
        const cells = splitTableRow(rowLine);
        // Normalize column count to match header length
        while (cells.length < headers.length) cells.push("");
        rows.push(cells.slice(0, headers.length));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // 2. Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      const level = headingMatch[1].length as 1 | 2 | 3;
      const content = headingMatch[2].trim();
      blocks.push({ type: "heading", level, content, runs: parseInlineRuns(content) });
      i++;
      continue;
    }

    // 3. Blockquote (> ...)
    if (trimmed.startsWith("> ")) {
      flushPara();
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("> ")) {
        quoteLines.push(lines[i].trim().slice(2));
        i++;
      }
      const qText = quoteLines.join("\n");
      blocks.push({ type: "quote", content: qText, runs: parseInlineRuns(qText) });
      continue;
    }

    // 4. Unordered / Ordered List
    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ulMatch || olMatch) {
      flushPara();
      const ordered = Boolean(olMatch);
      const items: InlineRun[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = ordered ? cur.match(/^\d+\.\s+(.+)$/) : cur.match(/^[-*]\s+(.+)$/);
        if (!m) break;
        items.push(parseInlineRuns(m[1]));
        i++;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    paraBuf.push(line);
    i++;
  }

  flushPara();
  return blocks;
}

/**
 * Splits a markdown message (including streaming unclosed code fences) into
 * structured blocks: headings, GFM tables, lists, blockquotes, prose with
 * inline bold and code runs, and fenced code blocks.
 */
export function parseContentBlocks(raw: string): ContentBlock[] {
  if (!raw) return [];
  const blocks: ContentBlock[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const prose = raw.slice(lastIndex, match.index);
      for (const b of parseProseSegment(prose)) blocks.push(b);
    }
    blocks.push({
      type: "code",
      lang: match[1]?.trim() || "text",
      content: match[2].replace(/\n$/, ""),
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    const tail = raw.slice(lastIndex);
    const openFence = tail.match(/```([a-zA-Z0-9_+-]*)\n([\s\S]*)$/);
    if (openFence && openFence.index !== undefined) {
      if (openFence.index > 0) {
        const before = tail.slice(0, openFence.index);
        for (const b of parseProseSegment(before)) blocks.push(b);
      }
      blocks.push({
        type: "code",
        lang: openFence[1]?.trim() || "text",
        content: openFence[2],
      });
    } else {
      for (const b of parseProseSegment(tail)) blocks.push(b);
    }
  }

  return blocks;
}
