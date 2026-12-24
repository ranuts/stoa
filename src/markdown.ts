export interface TextBlock {
  type: "text";
  id: string;
  content: string;
}

export interface CodeBlock {
  type: "code";
  id: string;
  lang: string;
  content: string;
}

export type ContentBlock = TextBlock | CodeBlock;

/**
 * Splits streaming or completed assistant output into plain prose segments and
 * fenced code blocks (supports unclosed fences while tokens are still streaming).
 */
export function parseContentBlocks(raw: string): ContentBlock[] {
  if (!raw) return [];
  const blocks: ContentBlock[] = [];
  const lines = raw.split("\n");

  let inCode = false;
  let codeLang = "";
  let buf: string[] = [];
  let idx = 0;

  const flush = () => {
    const text = buf.join("\n");
    if (!text && !inCode) return;
    if (inCode) {
      blocks.push({
        type: "code",
        id: `c-${idx++}`,
        lang: codeLang || "text",
        content: text,
      });
    } else if (text.trim()) {
      blocks.push({
        type: "text",
        id: `t-${idx++}`,
        content: text.trim(),
      });
    }
    buf = [];
  };

  for (const line of lines) {
    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      if (!inCode) {
        flush();
        inCode = true;
        codeLang = fence[1] ?? "";
      } else {
        flush();
        inCode = false;
        codeLang = "";
      }
      continue;
    }
    buf.push(line);
  }

  flush();
  return blocks;
}
