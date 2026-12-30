import { expect, test } from "nsh/test";
import { parseContentBlocks } from "./markdown";
import { createStreamPacer, parseStreamingBlocksCached } from "./stream-smooth";

test("a fast model's output is shown soon after it stops writing", async () => {
  let shown = "";
  const pacer = createStreamPacer((c) => {
    shown += c;
  }, 10);
  pacer.push("x".repeat(4000));
  // At the old cap of 95 characters per second this would take 26 seconds
  const deadline = Date.now() + 8000;
  while (shown.length <= 2500 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  expect(shown.length).toBeGreaterThan(2500);
  pacer.stop();
});

test("a long open list is drawn less often than separate paragraphs, and arrives complete", async () => {
  const commitsOf = async (start: string) => {
    let shown = "";
    const pacer = createStreamPacer((c) => {
      shown += c;
    }, 10);
    pacer.push(start);
    pacer.flushAll();
    let sent = start;
    let commits = 0;
    let before = shown.length;
    for (let i = 0; i < 40; i++) {
      const more = `- point ${i}\n`;
      sent += more;
      pacer.push(more);
      await new Promise((r) => setTimeout(r, 10));
      if (shown.length > before) commits++;
      before = shown.length;
    }
    pacer.flushAll();
    expect(shown).toBe(sent);
    return commits;
  };
  const item = `- ${"word ".repeat(20)}\n`;
  const paragraphs = await commitsOf(`${item}\n`.repeat(400));
  const list = await commitsOf(item.repeat(400));
  expect(list * 2).toBeLessThan(paragraphs);
});

test("a growing message parses the same as parsing it in one go", () => {
  const full = "# Title\n\nFirst.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nLast.\n\nEnd.";
  for (let i = 1; i <= full.length; i++) parseStreamingBlocksCached(full.slice(0, i));
  expect(JSON.stringify(parseStreamingBlocksCached(full))).toBe(JSON.stringify(parseContentBlocks(full)));
  const other = "Other\n\nmessage.";
  expect(JSON.stringify(parseStreamingBlocksCached(other))).toBe(JSON.stringify(parseContentBlocks(other)));
});

test("steps with code and loose lists look the same while they are written and afterwards", () => {
  for (const full of [
    "1. Do\n\n   ```py\n   a\n\n   - y\n\n   b\n   ```\n\n2. Next\n\nEnd\n\n~~~\nx\n\ny\n~~~\n\nq",
    "1. a\n\n1. b\n\n1. c\n\ntext\n\n- x\n\n    - y\n\n        - z\n\n**b**",
    "1. ```bash\n   a\n\n   b\n   ```\n2. c\n\npara\n\n\n\nlast",
    "- a\n\nRun this:\n\n   ```bash\n   ls\n   ```\n\nend",
    "Before\n\n$$\na = 1\n\nb = 2\n$$\n\nafter\n\nend",
    "1. a\n\n1. b\n\n2. c\n\n5. d\n\n- e\n\nend",
    "1.  ```py\n    if a:\n        b\n    ```\n2.  c\n\nend",
  ]) {
    for (let i = 1; i <= full.length; i++) parseStreamingBlocksCached(full.slice(0, i));
    expect(JSON.stringify(parseStreamingBlocksCached(full))).toBe(JSON.stringify(parseContentBlocks(full)));
  }
});
