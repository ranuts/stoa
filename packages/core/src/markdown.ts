import { parseInlineMarkdown, parseMarkdown, type MarkdownInline } from "ranlexer/markdown";
import { beautifyLatex } from "./latex";

export { beautifyLatex };

export type InlineRun =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "math"; text: string }
  | { type: "link"; text: string; url: string };

export type ContentBlock =
  | { type: "text"; content: string; runs?: InlineRun[] }
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; content: string; runs: InlineRun[] }
  | { type: "list"; ordered: boolean; items: InlineRun[][] }
  | { type: "quote"; content: string; runs: InlineRun[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "math"; content: string }
  | { type: "hr" }
  | { type: "code"; lang: string; content: string };

/**
 * ranlexer rewrites formulas while it parses and gives no way back to their source. So inside
 * formulas the characters it would rewrite are swapped for ones that no text contains, and swapped
 * back in every result. A `$` pair that was no formula therefore comes out as it went in.
 */
const SHIELDS: ReadonlyArray<readonly [source: string, shield: string]> = [
  ["\\|", "\ufdd0"],
  ["\\$", "\ufdd1"],
  ["\\", "\ufdd2"],
  ["{", "\ufdd3"],
  ["}", "\ufdd4"],
  ["^", "\ufdd5"],
  ["_", "\ufdd6"],
  ["$", "\ufdd7"],
];
const SHIELD_OF = new Map(SHIELDS);
const SOURCE_OF = new Map(SHIELDS.map(([source, shield]) => [shield, source]));

/** Code and escaped characters first, so a `$` in them opens nothing; then `$$` blocks, the `$` of `$HOME/bin:$PATH`, and `$` pairs. */
const FORMULA =
  /(`{3,}|~{3,})[\s\S]*?\1|(`+)[^\n]*?\2|\\[\s\S]|^[ \t]*\$\$[\s\S]*?(?:\$\$[ \t]*$|(?![\s\S]))|\$(?=[A-Z][A-Z_]+\b[^$\n]*\$[A-Z_]{2})|\$(?![$\s\d])(?:\\[^\n]| \$|[^\\$\n])+(?<! )\$/gm;

function shieldFormulas(raw: string): string {
  if (!raw.includes("$")) return raw;
  return raw.replace(FORMULA, (span) => {
    if (span === "$") return SHIELD_OF.get(span) ?? span;
    return /^\s*\$/.test(span) ? span.replace(/\\[|$]|[\\{}^_]/g, (c) => SHIELD_OF.get(c) ?? c) : span;
  });
}

function unshield(text: string): string {
  return text.replace(/[\ufdd0-\ufdd7]/g, (c) => SOURCE_OF.get(c) ?? c);
}

/** A table needs its `|` escaped, also within a formula, where it still means a plain `|`. */
function unshieldCell(cell: string): string {
  return unshield(cell.replaceAll("\ufdd0", "|"));
}

function mapInlines(nodes: MarkdownInline[]): InlineRun[] {
  return mapShielded(nodes).map((run) => {
    if (run.type === "math") {
      return { type: "math", text: beautifyLatex(unshield(run.text)).replaceAll("\n", " ") };
    }
    const text = unshield(run.text);
    return run.type === "link" ? { type: "link", text, url: unshield(run.url) } : { type: run.type, text };
  });
}

function mapShielded(nodes: MarkdownInline[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const n of nodes) {
    if ((n.type === "strong" || n.type === "italic") && /[`[$]/.test(n.text)) {
      const inner = parseInlineMarkdown(n.text);
      const hasStructured = inner.some((c) => c.type === "code" || c.type === "link" || c.type === "math");
      if (hasStructured) {
        const fallbackType = n.type === "strong" ? "bold" : "italic";
        for (const c of inner) {
          if (c.type === "text") out.push({ type: fallbackType, text: c.text });
          else if (c.type === "strong") out.push({ type: "bold", text: c.text });
          else out.push(c);
        }
        continue;
      }
    }
    if (n.type === "strong") out.push({ type: "bold", text: n.text });
    else out.push(n);
  }
  return out;
}

/** Parses inline Markdown using ranlexer's deterministic O(n) character scanner (zero regex). */
export function parseInlineRuns(text: string): InlineRun[] {
  return mapInlines(parseInlineMarkdown(shieldFormulas(text)));
}

/**
 * Splits a Markdown reply into typed ContentBlocks using `ranlexer/markdown`'s
 * deterministic block + inline AST parser (zero regex, streaming-safe).
 */
export function parseContentBlocks(raw: string): ContentBlock[] {
  if (!raw) return [];
  const ast = parseMarkdown(shieldFormulas(raw), { streaming: true });
  const blocks: ContentBlock[] = [];

  for (const node of ast) {
    switch (node.type) {
      case "code":
        blocks.push({ type: "code", lang: unshield(node.lang), content: unshield(node.content) });
        break;
      case "math":
        blocks.push({ type: "math", content: beautifyLatex(unshield(node.content)) });
        break;
      case "table":
        blocks.push({
          type: "table",
          headers: node.headers.map(unshieldCell),
          rows: node.rows.map((row) => row.map(unshieldCell)),
        });
        break;
      case "heading":
        blocks.push({
          type: "heading",
          level: node.level,
          content: unshield(node.text),
          runs: mapInlines(node.inlines),
        });
        break;
      case "blockquote":
        blocks.push({
          type: "quote",
          content: unshield(node.text),
          runs: mapInlines(node.inlines),
        });
        break;
      case "list":
        blocks.push({
          type: "list",
          ordered: node.ordered,
          items: node.items.map((item) => mapInlines(parseInlineMarkdown(item))),
        });
        break;
      case "paragraph": {
        const lines = node.text.split("\n");
        const hasDeepHeading = lines.some((l) => /^#{4,6}\s+.+$/.test(l));
        if (!hasDeepHeading) {
          blocks.push({
            type: "text",
            content: unshield(node.text),
            runs: mapInlines(node.inlines),
          });
        } else {
          let buf: string[] = [];
          const flushBuf = () => {
            if (buf.length === 0) return;
            const joined = buf.join("\n");
            blocks.push({
              type: "text",
              content: unshield(joined),
              runs: mapInlines(parseInlineMarkdown(joined)),
            });
            buf = [];
          };
          for (const line of lines) {
            const hm = /^(#{4,6})\s+(.+)$/.exec(line);
            if (hm) {
              flushBuf();
              const lvl = hm[1].length as 4 | 5 | 6;
              blocks.push({
                type: "heading",
                level: lvl,
                content: unshield(hm[2]),
                runs: mapInlines(parseInlineMarkdown(hm[2])),
              });
            } else {
              buf.push(line);
            }
          }
          flushBuf();
        }
        break;
      }
      case "hr":
        blocks.push({ type: "hr" });
        break;
    }
  }

  return blocks;
}
