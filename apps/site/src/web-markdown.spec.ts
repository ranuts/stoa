import { describe, expect, test } from "bun:test";
import { renderMarkdown } from "./web-markdown";

describe("web-markdown link sanitization", () => {
  test("renders safe internal and external links while refusing protocol-relative // URLs", () => {
    const ext = renderMarkdown("[Docs](https://stoa.chaxus.com/download)", "Copy");
    expect(ext).toContain('target="_blank"');
    expect(ext).toContain('rel="noopener noreferrer"');

    const internal = renderMarkdown("[Download](/download)", "Copy");
    expect(internal).toContain('href="/download"');
    expect(internal).not.toContain('target="_blank"');

    const protoRel = renderMarkdown("[Sneaky](//evil.example.com/phish)", "Copy");
    expect(protoRel).not.toContain('href="//evil.example.com');
  });

  test("renders tables immediately following paragraphs without blank lines, supports h5/h6, and omits duplicated data-copy-code payloads", () => {
    const tableMd = "Summary:\n| Col A | Col B |\n| --- | --- |\n| 1 | 2 |";
    const tableHtml = renderMarkdown(tableMd, "Copy");
    expect(tableHtml).toContain('<p class="md-p">Summary:</p>');
    expect(tableHtml).toContain('<table class="md-table">');
    expect(tableHtml).toContain("<td>1</td>");

    const headingsHtml = renderMarkdown("##### Level Five\n###### Level Six", "Copy");
    expect(headingsHtml).toContain('<h6 class="md-h md-h4">Level Five</h6>');
    expect(headingsHtml).toContain('<h6 class="md-h md-h4">Level Six</h6>');

    const codeHtml = renderMarkdown("```ts\nconst secret = 42;\n```", "Copy");
    expect(codeHtml).toContain('class="md-code-copy" data-copy-code>');
    expect(codeHtml).not.toContain('data-copy-code="');
  });

  test("renders inline and display LaTeX math via shared @stoa/core/markdown AST", () => {
    const html = renderMarkdown("Energy $E = mc^2$ and sum:\n\n$$\n\\sum_{i=1}^n x_i\n$$", "Copy");
    expect(html).toContain('class="md-math-inline"');
    expect(html).toContain('class="md-math-block"');
    expect(html).toContain("mc²");
  });

  test("preserves nested list depth, continued ordered list start, and task list checkboxes", () => {
    const md = [
      "- [x] Done task",
      "- [ ] Open task",
      "  - Nested bullet",
      "",
      "1. First step",
      "",
      "   ```ts",
      "   const a = 1;",
      "   ```",
      "",
      "2. Second step",
    ].join("\n");
    const html = renderMarkdown(md, "Copy");
    expect(html).toContain('class="md-task-item"');
    expect(html).toContain("checked");
    expect(html).toContain("md-depth-1");
    expect(html).toContain('start="2"');
  });
});
