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
});
