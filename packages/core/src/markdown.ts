import {
  beautifyLatex as ranBeautifyLatex,
  parseInlineMarkdown,
  parseMarkdown,
  type MarkdownInline,
} from "ranlexer/markdown";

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

function mapInlines(nodes: MarkdownInline[], depth = 0): InlineRun[] {
  const out: InlineRun[] = [];
  for (const n of nodes) {
    if ((n.type === "strong" || n.type === "italic") && depth < 1 && (n.text.includes("`") || n.text.includes("["))) {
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

/** Converts common LaTeX expressions into clean Unicode math via ranlexer/markdown. */
export function beautifyLatex(tex: string): string {
  return ranBeautifyLatex(tex);
}

/** Parses inline Markdown using ranlexer's deterministic O(n) character scanner (zero regex). */
export function parseInlineRuns(text: string): InlineRun[] {
  return mapInlines(parseInlineMarkdown(text));
}

/**
 * Splits a Markdown reply into typed ContentBlocks using `ranlexer/markdown`'s
 * deterministic block + inline AST parser (zero regex, streaming-safe).
 */
export function parseContentBlocks(raw: string): ContentBlock[] {
  if (!raw) return [];
  const ast = parseMarkdown(raw, { streaming: true });
  const blocks: ContentBlock[] = [];

  for (const node of ast) {
    switch (node.type) {
      case "code":
        blocks.push({ type: "code", lang: node.lang, content: node.content });
        break;
      case "math":
        blocks.push({ type: "math", content: node.content });
        break;
      case "table":
        blocks.push({ type: "table", headers: node.headers, rows: node.rows });
        break;
      case "heading":
        blocks.push({
          type: "heading",
          level: node.level,
          content: node.text,
          runs: mapInlines(node.inlines),
        });
        break;
      case "blockquote":
        blocks.push({
          type: "quote",
          content: node.text,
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
            content: node.text,
            runs: mapInlines(node.inlines),
          });
        } else {
          let buf: string[] = [];
          const flushBuf = () => {
            if (buf.length === 0) return;
            const joined = buf.join("\n");
            blocks.push({
              type: "text",
              content: joined,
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
                content: hm[2],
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
