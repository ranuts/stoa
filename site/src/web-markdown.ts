/**
 * Fast, safe, zero-dependency Markdown renderer for Stoa Web.
 * Escapes all raw HTML first, renders fenced code blocks with language headers
 * & copy buttons, headings, lists, blockquotes, inline code, links, bold/italic.
 */

export function escapeHtml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderInline(raw: string): string {
  let out = escapeHtml(raw);
  // Inline code spans first so inner markdown isn't formatted
  const codePlaceholders: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code class="md-inline-code">${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Links [text](https://... or /...)
  out = out.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g,
    (_, label: string, href: string) => {
      const external = href.startsWith("http");
      const extra = external ? ` target="_blank" rel="noopener noreferrer"` : "";
      return `<a class="md-link" href="${href}"${extra}>${label}</a>`;
    },
  );
  // Bold
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  for (let i = 0; i < codePlaceholders.length; i++) {
    out = out.replaceAll(`\u0000CODE${i}\u0000`, codePlaceholders[i]);
  }
  return out;
}

export function renderMarkdown(md: string, copyLabel: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (including unclosed streaming fence)
    const fenceMatch = line.match(/^```([\w.+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "text";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const codeRaw = codeLines.join("\n");
      blocks.push(
        `<div class="md-code-wrap"><div class="md-code-head"><span class="md-code-lang">${escapeHtml(
          lang,
        )}</span><button type="button" class="md-code-copy" data-copy-code="${escapeHtml(
          codeRaw,
        )}">${escapeHtml(copyLabel)}</button></div><pre class="md-pre"><code>${escapeHtml(
          codeRaw,
        )}</code></pre></div>`,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level + 1} class="md-h md-h${level}">${renderInline(headingMatch[2])}</h${level + 1}>`);
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(`<blockquote class="md-quote">${renderInline(quoteLines.join(" "))}</blockquote>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\d+\.\s+/, ""))}</li>`);
        i++;
      }
      blocks.push(`<ol class="md-ol">${items.join("")}</ol>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^[-*]\s+/, ""))}</li>`);
        i++;
      }
      blocks.push(`<ul class="md-ul">${items.join("")}</ul>`);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i]) &&
      !/^[-*]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(`<p class="md-p">${renderInline(paraLines.join("\n")).replaceAll("\n", "<br />")}</p>`);
  }

  return blocks.join("\n");
}
