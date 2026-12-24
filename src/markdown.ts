import {
  beautifyLatex as ranBeautifyLatex,
  parseInlineMarkdown,
  parseMarkdown,
  type MarkdownInline,
} from "./vendor/ranlexer/markdown";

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

function mapInlines(nodes: MarkdownInline[]): InlineRun[] {
  return nodes.map((n): InlineRun => {
    if (n.type === "strong") return { type: "bold", text: n.text };
    return n;
  });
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
      case "paragraph":
        blocks.push({
          type: "text",
          content: node.text,
          runs: mapInlines(node.inlines),
        });
        break;
      case "hr":
        blocks.push({
          type: "text",
          content: "───",
          runs: [{ type: "text", text: "───" }],
        });
        break;
    }
  }

  return blocks;
}
