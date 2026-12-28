import { describe, expect, test } from "bun:test";
import path from "node:path";
import { renderMarkdown } from "./web-markdown";

// A synchronous infinite loop cannot be timed out in-process, so render in a child that can be killed.
function renderWithDeadline(md: string): string {
  const script = `import { renderMarkdown } from ${JSON.stringify(path.join(import.meta.dir, "web-markdown.ts"))};
process.stdout.write(renderMarkdown(${JSON.stringify(md)}, "Copy"));`;
  const proc = Bun.spawnSync([process.execPath, "-e", script], { timeout: 4000 });
  if (proc.exitCode !== 0) throw new Error(`render hung or crashed for ${JSON.stringify(md)}: ${proc.stderr}`);
  return proc.stdout.toString();
}

describe("renderMarkdown", () => {
  test.each([
    ["```c#\nint x;\n```", "c#"],
    ['```ts title="x"\nlet a = 1;\n```', "ts"],
    ["```{python}\npass\n```", "python"],
    ["```c#", "c#"],
    ["```\nplain\n```", "text"],
  ])("renders fence %j as a %s block", (md, lang) => {
    const html = renderWithDeadline(md);
    expect(html).toContain(`<span class="md-code-lang">${lang}</span>`);
    expect(html).not.toContain("title=");
  });

  test.each(["## ", "# ", "text\n## ", "```a`b", "````md", "```inline``` tail", "> ", "- ", "1. "])(
    "terminates on %j",
    (md) => {
      expect(renderWithDeadline(md).length).toBeGreaterThan(0);
    },
  );

  test("terminates on every streamed prefix", () => {
    const md = '# T\n\nshow ```c# code\n\n```ts title="x"\nlet a;\n```\n\n## \n- a\n1. b\n> q\n| a | b |\n|---|---|\n| 1 | 2 |\n---\n';
    const script = `import { renderMarkdown } from ${JSON.stringify(path.join(import.meta.dir, "web-markdown.ts"))};
const md = ${JSON.stringify(md)};
for (let i = 0; i <= md.length; i++) renderMarkdown(md.slice(0, i), "Copy");`;
    expect(Bun.spawnSync([process.execPath, "-e", script], { timeout: 4000 }).exitCode).toBe(0);
  });

  test("keeps ordinary blocks and escapes HTML", () => {
    const html = renderMarkdown("## Title\nline 1\nline 2\n\n<script>", "Copy");
    expect(html).toContain("Title</h3>");
    expect(html).toContain("line 1<br />line 2");
    expect(html).toContain("&lt;script&gt;");
  });
});

test("inline code keeps dollar signs as typed", () => {
  const html = renderMarkdown("Use `$$` and `$&` here", "Copy");
  expect(html).toContain(">$$</code>");
  expect(html).toContain(">$&amp;</code>");
});
