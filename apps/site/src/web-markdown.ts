import {
  parseContentBlocks,
  parseInlineRuns,
  type InlineRun,
} from "@stoa/core/markdown";
import { tokenizeCode } from "ranlexer/stream";

/**
 * Thin, XSS-safe HTML renderer for Stoa Web powered by `@stoa/core/markdown`
 * (`ranlexer/markdown` AST with LaTeX math parity) and `ranlexer/stream` syntax highlighting.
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

function isSafeLinkUrl(raw: string): boolean {
  const href = raw.trim();
  return /^https?:\/\/[^\s]+$/i.test(href) || /^\/(?!\/)[^\s]*$/.test(href);
}

function renderRuns(runs: InlineRun[]): string {
  let out = "";
  for (const r of runs) {
    switch (r.type) {
      case "text":
        out += escapeHtml(r.text).replaceAll("\n", "<br />");
        break;
      case "bold":
        out += `<strong>${escapeHtml(r.text)}</strong>`;
        break;
      case "italic":
        out += `<em>${escapeHtml(r.text)}</em>`;
        break;
      case "code":
        out += `<code class="md-inline-code">${escapeHtml(r.text)}</code>`;
        break;
      case "math":
        out += `<span class="md-math-inline">${escapeHtml(r.text)}</span>`;
        break;
      case "link": {
        if (isSafeLinkUrl(r.url)) {
          const href = escapeHtml(r.url.trim());
          const external = /^https?:\/\//i.test(r.url.trim());
          const extra = external ? ` target="_blank" rel="noopener noreferrer"` : "";
          out += `<a class="md-link" href="${href}"${extra}>${escapeHtml(r.text)}</a>`;
        } else {
          out += escapeHtml(`[${r.text}](${r.url})`);
        }
        break;
      }
    }
  }
  return out;
}

export function renderMarkdown(md: string, copyLabel: string): string {
  const ast = parseContentBlocks(md.replace(/\r\n/g, "\n"));
  const blocks: string[] = [];

  for (const node of ast) {
    switch (node.type) {
      case "code": {
        const lang = node.lang.trim().split(/\s+/)[0]?.replace(/[^\w.+#-]/g, "") || "text";
        const highlighted = highlightCode(node.content, lang);
        blocks.push(
          `<div class="md-code-wrap"><div class="md-code-head"><span class="md-code-lang">${escapeHtml(
            lang,
          )}</span><button type="button" class="md-code-copy" data-copy-code>${escapeHtml(
            copyLabel,
          )}</button></div><pre class="md-pre"><code>${highlighted}</code></pre></div>`,
        );
        break;
      }
      case "math":
        blocks.push(`<div class="md-math-block">${escapeHtml(node.content)}</div>`);
        break;
      case "hr":
        blocks.push(`<hr class="md-hr" />`);
        break;
      case "table": {
        const thead = `<thead><tr>${node.headers
          .map((h) => `<th>${renderRuns(parseInlineRuns(h))}</th>`)
          .join("")}</tr></thead>`;
        const tbody = `<tbody>${node.rows
          .map(
            (r) =>
              `<tr>${r.map((c) => `<td>${renderRuns(parseInlineRuns(c))}</td>`).join("")}</tr>`,
          )
          .join("")}</tbody>`;
        blocks.push(
          `<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`,
        );
        break;
      }
      case "heading": {
        const tagLevel = Math.min(6, node.level + 1);
        blocks.push(
          `<h${tagLevel} class="md-h md-h${Math.min(4, node.level)}">${renderRuns(
            node.runs,
          )}</h${tagLevel}>`,
        );
        break;
      }
      case "quote":
        blocks.push(`<blockquote class="md-quote">${renderRuns(node.runs)}</blockquote>`);
        break;
      case "list": {
        const tag = node.ordered ? "ol" : "ul";
        const cls = node.ordered ? "md-ol" : "md-ul";
        const items = node.items.map((runs) => `<li>${renderRuns(runs)}</li>`).join("");
        blocks.push(`<${tag} class="${cls}">${items}</${tag}>`);
        break;
      }
      case "text":
        blocks.push(
          `<p class="md-p">${renderRuns(node.runs ?? parseInlineRuns(node.content))}</p>`,
        );
        break;
    }
  }

  return blocks.join("\n");
}
