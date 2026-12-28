import { tokenizeCode } from "ranlexer/stream";

/**
 * Fast, safe Markdown renderer for Stoa Web powered by `ranlexer` syntax highlighting.
 * Escapes all raw HTML first; renders fenced code blocks with language headers,
 * syntax token spans & 1-click Copy buttons, headings, lists, blockquotes, tables,
 * horizontal rules, inline code, links, bold/italic.
 */

export function escapeHtml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const TOKEN_CACHE_MAX = 96;
const highlightCache = new Map<string, string>();

function highlightCode(code: string, lang: string): string {
  const lower = (lang || "").trim().toLowerCase();
  if (!code || lower === "text" || lower === "txt" || lower === "plain" || code.length > 10_000) {
    return escapeHtml(code);
  }
  const cacheKey = `${lower}\0${code}`;
  const cached = highlightCache.get(cacheKey);
  if (cached !== undefined) {
    highlightCache.delete(cacheKey);
    highlightCache.set(cacheKey, cached);
    return cached;
  }

  let html = "";
  try {
    const tokens = tokenizeCode(code, lower);
    for (const tok of tokens) {
      const escaped = escapeHtml(tok.text);
      if (tok.kind === "plain" || tok.kind === "punct") {
        html += escaped;
      } else {
        html += `<span class="tok-${tok.kind}">${escaped}</span>`;
      }
    }
  } catch {
    html = escapeHtml(code);
  }

  if (highlightCache.size >= TOKEN_CACHE_MAX) {
    const oldest = highlightCache.keys().next().value;
    if (oldest !== undefined) highlightCache.delete(oldest);
  }
  highlightCache.set(cacheKey, html);
  return html;
}

function renderInline(raw: string): string {
  let out = escapeHtml(raw);
  const codePlaceholders: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code class="md-inline-code">${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  out = out.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/|\/(?!\/))[^\s)]+)\)/g,
    (_, label: string, href: string) => {
      const external = href.startsWith("http");
      const extra = external ? ` target="_blank" rel="noopener noreferrer"` : "";
      return `<a class="md-link" href="${href}"${extra}>${label}</a>`;
    },
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  for (let i = 0; i < codePlaceholders.length; i++) {
    out = out.replaceAll(`\u0000CODE${i}\u0000`, () => codePlaceholders[i]);
  }
  return out;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  return (
    idx + 1 < lines.length &&
    lines[idx].includes("|") &&
    /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1])
  );
}

export function renderMarkdown(md: string, copyLabel: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (including streaming unclosed fence)
    const fenceMatch = line.match(/^```([^`]*)$/);
    if (fenceMatch) {
      const lang = fenceMatch[1].trim().split(/\s+/)[0].replace(/[^\w.+#-]/g, "") || "text";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const codeRaw = codeLines.join("\n");
      const highlighted = highlightCode(codeRaw, lang);
      blocks.push(
        `<div class="md-code-wrap"><div class="md-code-head"><span class="md-code-lang">${escapeHtml(
          lang,
        )}</span><button type="button" class="md-code-copy" data-copy-code>${escapeHtml(
          copyLabel,
        )}</button></div><pre class="md-pre"><code>${highlighted}</code></pre></div>`,
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      blocks.push(`<hr class="md-hr" />`);
      i++;
      continue;
    }

    // Markdown table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      blocks.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const tagLevel = Math.min(6, level + 1);
      blocks.push(
        `<h${tagLevel} class="md-h md-h${Math.min(4, level)}">${renderInline(headingMatch[2])}</h${tagLevel}>`,
      );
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

    // Paragraph: always takes the current line, so lines no branch matched cannot stall the loop
    const paraLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i]) &&
      !/^[-*]\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i].trim()) &&
      !isTableStart(lines, i)
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      `<p class="md-p">${renderInline(paraLines.join("\n")).replaceAll("\n", "<br />")}</p>`,
    );
  }

  return blocks.join("\n");
}
